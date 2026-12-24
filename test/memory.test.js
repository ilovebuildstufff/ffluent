/*jshint node:true*/
/*global describe,it,before,after,beforeEach,afterEach*/
'use strict';

var assert = require('assert');
var childProcess = require('child_process');
var events = require('events');
var fs = require('fs');
var os = require('os');
var path = require('path');
var stream = require('stream');
var util = require('util');
var ffmpeg = require('../index');
var mp4Stream = require('../lib/mp4-stream');
var utils = require('../lib/utils');

var video = path.join(__dirname, 'assets', 'testvideo-43.avi');
var probe = util.promisify(ffmpeg.ffprobe);

// Sends data in pieces, like a download
function streamOf(data, size) {
  var chunks = [];
  for (var i = 0; i < data.length; i += size || 5000) {
    chunks.push(data.subarray(i, i + (size || 5000)));
  }
  return stream.Readable.from(chunks, { objectMode: false });
}

// Names of the boxes at the top level of an MP4 file
function boxes(data) {
  var names = [];
  for (var pos = 0; pos + 8 <= data.length; pos += data.readUInt32BE(pos)) {
    names.push(data.toString('latin1', pos + 4, pos + 8));
  }
  return names;
}

function frameHashes(file, options) {
  var args = ['-v', 'error', '-i', file].concat(options || [], '-f', 'framemd5', '-');
  var ran = childProcess.spawnSync('ffmpeg', args, { encoding: 'utf8' });
  assert.strictEqual(ran.stderr, '');
  return ran.stdout;
}

describe('Memory and streams', function() {
  this.timeout(20000);

  before(async function() {
    this.assets = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-'));
    this.mp4 = path.join(this.assets, 'in.mp4');
    this.fast = path.join(this.assets, 'fast.mp4');

    // The index is at the end, and there is too much data for ffmpeg to go back to in a stream
    await ffmpeg('testsrc=size=320x240:rate=10:duration=4').inputFormat('lavfi')
      .input('sine=duration=4').inputFormat('lavfi')
      .videoCodec('mpeg4').videoBitrate('2000k', true).audioCodec('aac').run({ to: this.mp4 });
    await ffmpeg(this.mp4).outputOptions(['-c copy', '-movflags +faststart']).run({ to: this.fast });

    this.data = fs.readFileSync(this.mp4);
    assert.deepStrictEqual(boxes(this.data).slice(-2), ['mdat', 'moov']);
    assert(this.data.length > 300000);
  });

  after(function() {
    fs.rmSync(this.assets, { recursive: true });
  });

  // Temporary files go to an own directory, which must be empty after each test
  beforeEach(function() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffluent-test-'));
    this.out = path.join(this.dir, 'out.avi');
    this.tmp = path.join(this.dir, 'tmp');
    fs.mkdirSync(this.tmp);
    this.env = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
    process.env.TMPDIR = process.env.TEMP = process.env.TMP = this.tmp;
  });

  afterEach(async function() {
    for (var name in this.env) {
      if (this.env[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = this.env[name];
      }
    }

    // ffprobe can still have a file open just after ffmpeg has finished
    for (var i = 0; i < 30 && fs.readdirSync(this.tmp).length; i++) {
      await new Promise(function(resolve) { setTimeout(resolve, 100); });
    }
    assert.deepStrictEqual(fs.readdirSync(this.tmp), []);
    fs.rmSync(this.dir, { recursive: true });
  });

  describe('input from memory', function() {
    it('should accept a Buffer', async function() {
      await ffmpeg(this.data).run({ to: this.out });
      assert.strictEqual(Math.round((await probe(this.out)).format.duration), 4);
    });

    it('should accept a Uint8Array and an ArrayBuffer', async function() {
      var bytes = new Uint8Array(this.data);
      await ffmpeg(bytes).run({ to: this.out });
      await ffmpeg({ source: bytes.buffer }).run({ to: this.out });
      assert(fs.statSync(this.out).size > 0);
    });

    it('should only use the part that a view shows', async function() {
      var padded = Buffer.concat([Buffer.alloc(100, 1), this.data, Buffer.alloc(100, 1)]);
      var part = new Uint8Array(padded.buffer, padded.byteOffset + 100, this.data.length);
      await ffmpeg(part).run({ to: this.out });
      assert(fs.statSync(this.out).size > 0);
    });

    it('should accept samples', async function() {
      await ffmpeg(new Float32Array(8000)).inputFormat('f32le').inputOptions('-ar 8000').run({ to: this.out });
      assert.strictEqual(Math.round((await probe(this.out)).format.duration), 1);
    });

    it('should accept several Buffers, next to a stream', async function() {
      var wav = fs.readFileSync(path.join(__dirname, 'assets', 'testaudio-one.wav'));
      var result = await ffmpeg(this.data).input(wav).input(streamOf(wav))
        .outputOptions(['-map 0:v', '-map 1:a', '-map 2:a']).run({ to: this.out });
      assert.match(result.stderr, /Input #2/);
      assert.strictEqual((await probe(this.out)).streams.length, 3);
    });

    it('should report progress in percent', async function() {
      var percent;
      await ffmpeg(this.data).on('progress', function(progress) { percent = progress.percent; }).run({ to: this.out });
      assert(percent > 90 && percent <= 105, String(percent));
    });

    it('should work with events, and have removed its files in the end event', async function() {
      var command = ffmpeg(this.data).save(this.out);
      await events.once(command, 'end');
      assert.deepStrictEqual(fs.readdirSync(this.tmp), []);
    });

    it('should work with ffprobe', async function() {
      assert.strictEqual((await probe(this.data)).streams.length, 2);
    });

    it('should work for clones and when the command runs again', async function() {
      var command = ffmpeg(this.data);
      var second = path.join(this.dir, 'second.avi');
      await Promise.all([command.clone().run({ to: this.out }), command.clone().run({ to: second })]);
      await command.run({ to: this.out });
      assert(fs.statSync(second).size > 0);
    });

    it('should take screenshots', async function() {
      var command = ffmpeg(this.data).screenshots({ count: 2, folder: this.dir, filename: '%i-%r.png' });
      await events.once(command, 'end');
      assert(fs.existsSync(path.join(this.dir, '1-320x240.png')));
      assert(fs.existsSync(path.join(this.dir, '2-320x240.png')));
    });

    it('should remove its files when the command fails or is cancelled', async function() {
      await assert.rejects(ffmpeg(Buffer.from('this is not a video')).run({ to: this.out }), /Invalid data/);
      assert.deepStrictEqual(fs.readdirSync(this.tmp), []);

      var controller = new AbortController();
      var running = ffmpeg(this.data).run({ to: this.out, signal: controller.signal });
      controller.abort();
      await assert.rejects(running, { name: 'AbortError' });
    });

    it('should report when the file cannot be written', async function() {
      process.env.TMPDIR = process.env.TEMP = process.env.TMP = path.join(this.dir, 'missing');
      await assert.rejects(ffmpeg(this.data).run({ to: this.out }), { code: 'ENOENT' });
      process.env.TMPDIR = process.env.TEMP = process.env.TMP = this.tmp;
    });
  });

  describe('toBuffer()', function() {
    it('should resolve with the output', async function() {
      var data = await ffmpeg(path.join(__dirname, 'assets', 'testaudio-one.wav')).format('flac').toBuffer();
      assert(Buffer.isBuffer(data));
      assert.strictEqual((await probe(data)).format.format_name, 'flac');
    });

    it('should make a normal MP4 file', async function() {
      var data = await ffmpeg(this.data).videoCodec('mpeg4').format('mp4').toBuffer();
      var names = boxes(data);
      assert(names.indexOf('moov') !== -1);
      assert.strictEqual(names.indexOf('moof'), -1);
    });

    it('should ask for a format', async function() {
      await assert.rejects(ffmpeg(video).toBuffer(), /format/);
    });

    it('should reject when ffmpeg fails', async function() {
      await assert.rejects(ffmpeg('missing.avi').format('avi').toBuffer(), /No such file/);
    });

    it('should stop when the signal is aborted', async function() {
      await assert.rejects(ffmpeg(video).format('avi').toBuffer({ signal: AbortSignal.abort() }), { name: 'AbortError' });
    });
  });

  describe('MP4 streams', function() {
    it('should read a file with the index at the end', async function() {
      var copy = path.join(this.dir, 'copy.mp4');
      await ffmpeg(streamOf(this.data)).outputOptions('-c copy').run({ to: copy });
      assert.strictEqual(frameHashes(copy), frameHashes(this.mp4));
    });

    it('should not matter how the data is divided', async function() {
      var data = this.data;
      var input = stream.Readable.from((function*() {
        for (var i = 0; i < 100; i++) { yield data.subarray(i, i + 1); }
        yield data.subarray(100);
      })(), { objectMode: false });
      var copy = path.join(this.dir, 'copy.mp4');
      await ffmpeg(input).outputOptions('-c copy').run({ to: copy });
      assert.strictEqual(frameHashes(copy), frameHashes(this.mp4));
    });

    it('should not wait for the end when the index comes first', async function() {
      var data = fs.readFileSync(this.fast);
      var input = new stream.PassThrough();
      var command = ffmpeg(input).outputOptions(['-c copy', '-frames:v 5', '-an']);
      command.on('start', function() { input.write(data); });
      await command.run({ to: this.out });
      assert.strictEqual(input.writableEnded, false);
    });

    it('should start ffmpeg before the stream has data', async function() {
      var data = this.data;
      var input = new stream.PassThrough();
      var copy = path.join(this.dir, 'copy.mp4');
      var command = ffmpeg(input).outputOptions('-c copy');
      command.on('start', function() { input.end(data); });
      await command.run({ to: copy });
      assert.strictEqual(frameHashes(copy), frameHashes(this.mp4));
    });

    it('should report a stream that stops in the middle', async function() {
      await assert.rejects(ffmpeg(streamOf(this.data.subarray(0, 100000))).run({ to: this.out }), /ffmpeg exited/);
    });

    it('should clean up when it is cancelled while it still receives data', async function() {
      var controller = new AbortController();
      var input = new stream.PassThrough();
      input.write(this.data.subarray(0, 100000));
      var running = ffmpeg(input).run({ to: this.out, signal: controller.signal });
      setTimeout(function() { controller.abort(); }, 1500);
      await assert.rejects(running, { name: 'AbortError' });
    });

    it('should report an error of the stream', async function() {
      var data = this.data;
      var input = stream.Readable.from((function*() {
        yield data.subarray(0, 100000);
        throw new Error('lost connection');
      })(), { objectMode: false });
      await assert.rejects(ffmpeg(input).run({ to: this.out }), /Input stream error: lost connection/);
    });

    it('should write MP4 to a stream', async function() {
      var target = fs.createWriteStream(this.out);
      await ffmpeg(this.mp4).outputOptions('-c copy').format('mp4').run({ to: target });

      // Compare the encoded data: older ffmpeg versions (4.4) play the start of the sound in such files that they
      // should skip.  The edit list ('elst') tells players to skip it, and keeps sound and picture in sync.
      function packets(file) {
        return frameHashes(file, ['-c', 'copy']).match(/^[01],.*$/gm).map(function(line) {
          return line[0] + line.split(/, */)[5];
        });
      }
      assert.deepStrictEqual(packets(this.out).sort(), packets(this.mp4).sort());
      assert(fs.readFileSync(this.out).includes('elst'));
    });

    it('should keep other movflags, and not change own fragment settings', function() {
      function args(command) {
        return command.output(new stream.PassThrough())._getArguments().join(' ');
      }

      assert.match(args(ffmpeg(video).format('mp4').outputOptions('-movflags +faststart')), /\+faststart -movflags \+frag_keyframe\+empty_moov\+delay_moov pipe:1$/);
      assert.match(args(ffmpeg(video).format('mp4').outputOptions('-movflags frag_every_frame')), /frag_every_frame pipe:1$/);
      assert.doesNotMatch(args(ffmpeg(video).format('avi')), /movflags/);
      assert.doesNotMatch(ffmpeg(video).format('mp4').output('out.mp4')._getArguments().join(' '), /movflags/);
    });

    it('should take screenshots at a percentage', async function() {
      var command = ffmpeg(streamOf(this.data)).screenshots({ count: 2, folder: this.dir, filename: '%s-%r.png' });
      var filenames = (await events.once(command, 'filenames'))[0];
      await events.once(command, 'end');
      assert.strictEqual(filenames.length, 2);
      filenames.forEach(function(name) {
        assert.match(name, /-320x240\.png$/);
        assert(fs.existsSync(path.join(this.dir, name)));
      }, this);
    });
  });

  describe('progress of a part', function() {
    async function lastPercent(command, out) {
      var percent;
      command.on('progress', function(progress) { percent = progress.percent; });
      await command.run({ to: out });
      return percent;
    }

    it('should end at 100 with duration()', async function() {
      var percent = await lastPercent(ffmpeg(this.mp4).duration(1), this.out);
      assert(percent > 90 && percent <= 100, String(percent));
    });

    it('should end at 100 with seekInput()', async function() {
      var percent = await lastPercent(ffmpeg(this.mp4).seekInput('00:00:02'), this.out);
      assert(percent > 90 && percent <= 100, String(percent));
    });
  });

  describe('MP4 index', function() {
    function box(type, body) {
      var header = Buffer.alloc(8);
      header.writeUInt32BE(8 + body.length);
      header.write(type, 4, 'latin1');
      return Buffer.concat([header, body]);
    }

    function index(type, positions) {
      var size = type === 'stco' ? 4 : 8;
      var table = Buffer.alloc(8 + positions.length * size);
      table.writeUInt32BE(positions.length, 4);
      positions.forEach(function(position, i) {
        table.writeUIntBE(position, 8 + i * size + size - 4, 4);
      });
      return ['stbl', 'minf', 'mdia', 'trak', 'moov'].reduce(function(body, parent) {
        return box(parent, body);
      }, box(type, table));
    }

    it('should only change positions in front of the index', function() {
      ['stco', 'co64'].forEach(function(type) {
        var moov = index(type, [10, 100, 199, 200]);
        assert.strictEqual(mp4Stream.movePositions(moov, 50, 200, 1000), true);
        assert.deepStrictEqual(moov, index(type, [10, 1100, 1199, 200]));
      });
    });

    it('should refuse an index that it cannot change', function() {
      assert.strictEqual(mp4Stream.movePositions(index('stco', [0xfffffff0]), 0, 0xffffffff, 1000), false);
      assert.strictEqual(mp4Stream.movePositions(box('moov', box('cmov', Buffer.alloc(20))), 0, 100, 10), false);
      assert.strictEqual(mp4Stream.movePositions(box('moov', Buffer.alloc(20, 1)), 0, 100, 10), false);

      var broken = index('stco', [100]);
      broken.writeUInt32BE(5000, broken.length - 8);
      assert.strictEqual(mp4Stream.movePositions(broken, 0, 200, 10), false);
    });

    it('should recognise files with the data first', function() {
      var ftyp = box('ftyp', Buffer.from('isom0000'));
      var mdat = box('mdat', Buffer.alloc(8));
      var long = Buffer.alloc(16);
      long.writeUInt32BE(1);
      long.write('mdat', 4);

      assert.strictEqual(mp4Stream.isDataFirst(Buffer.concat([ftyp, mdat])), true);
      assert.strictEqual(mp4Stream.isDataFirst(Buffer.concat([ftyp, box('free', Buffer.alloc(0)), long])), true);
      assert.strictEqual(mp4Stream.isDataFirst(Buffer.concat([ftyp, box('moov', mdat)])), false);
      assert.strictEqual(mp4Stream.isDataFirst(Buffer.concat([ftyp, box('moof', mdat)])), false);
      assert.strictEqual(mp4Stream.isDataFirst(ftyp), undefined);
      assert.strictEqual(mp4Stream.isDataFirst(Buffer.from('RIFF1234AVI ')), false);
      assert.strictEqual(mp4Stream.isDataFirst(Buffer.alloc(100)), false);
      assert.strictEqual(mp4Stream.isDataFirst(Buffer.concat([ftyp, Buffer.alloc(8)])), false);
    });
  });

  describe('partDuration', function() {
    function part(command, duration) {
      return utils.partDuration(command, duration);
    }

    it('should use the times of the input and the output', function() {
      assert.strictEqual(part(ffmpeg('a').output('b'), 10), null);
      assert.strictEqual(part(ffmpeg('a').duration('00:00:04').output('b'), 10), 4);
      assert.strictEqual(part(ffmpeg('a').duration(20).output('b'), 10), null);
      assert.strictEqual(part(ffmpeg('a').seekInput(8).duration(4).output('b'), 10), 2);
      assert.strictEqual(part(ffmpeg('a').inputOptions('-to 6').seek(1).output('b'), 10), 5);
      assert.strictEqual(part(ffmpeg('a').seekInput(2).outputOptions('-to 5').output('b'), 10), 5);
      assert.strictEqual(part(ffmpeg('a').output('b').duration(3).output('c').duration(5), 10), 5);
    });

    it('should not guess', function() {
      assert.strictEqual(part(ffmpeg('a').duration('500ms').output('b'), 10), null);
      assert.strictEqual(part(ffmpeg('a').seekInput(20).output('b'), 10), null);
      assert.strictEqual(part(ffmpeg('a').loop(4).output('b'), 10), null);
      assert.strictEqual(part(ffmpeg('a').input('c').duration(4).output('b'), 10), null);
    });
  });
});
