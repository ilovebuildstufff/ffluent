/*jshint node:true*/
/*global describe,it,beforeEach,afterEach*/
'use strict';

var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var events = require('events');
var stream = require('stream');
var ffmpeg = require('../index');

var video = path.join(__dirname, 'assets', 'testvideo-43.avi');

// An endless input, so that only cancelling or a timeout can stop the command
function endless() {
  return ffmpeg('testsrc=size=64x64:rate=10').inputFormat('lavfi').native();
}

// True once the process is gone
function hasExited(proc) {
  return proc.exitCode !== null || proc.signalCode !== null;
}

describe('Promises', function() {
  this.timeout(20000);

  beforeEach(function() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffluent-'));
    this.out = path.join(this.dir, 'out.avi');
  });

  // Also checks that no process still uses the files: Windows would refuse to remove them
  afterEach(function() {
    fs.rmSync(this.dir, { recursive: true });
  });

  describe('run() with options', function() {
    it('should resolve with the ffmpeg output once the file is written', async function() {
      var result = await ffmpeg(video).run({ to: this.out });

      assert(fs.statSync(this.out).size > 0);
      assert.strictEqual(result.stdout, '');
      assert.match(result.stderr, /Output #0, avi/);
    });

    it('should use the outputs that are already set', async function() {
      var second = path.join(this.dir, 'second.avi');
      await ffmpeg(video).output(this.out).output(second).run({});

      assert(fs.existsSync(this.out));
      assert(fs.existsSync(second));
    });

    it('should wait until an output stream has written everything', async function() {
      var chunks = [];
      var slow = new stream.Writable({
        write: function(chunk, encoding, cb) {
          setTimeout(function() { chunks.push(chunk); cb(); }, 5);
        },
        final: function(cb) {
          setTimeout(function() { chunks.push('last'); cb(); }, 200);
        }
      });

      await ffmpeg(video).format('avi').run({ to: slow });

      assert.strictEqual(chunks.pop(), 'last');
      assert(chunks.length > 0);
    });

    it('should not wait for the end of a stream it must leave open', async function() {
      var size = 0;
      var target = new stream.Writable({
        write: function(chunk, encoding, cb) { size += chunk.length; cb(); }
      });

      await ffmpeg(video).format('avi').output(target, { end: false }).run({});

      assert(size > 0);
      assert.strictEqual(target.writableEnded, false);
    });

    it('should still emit events', async function() {
      var seen = [];
      var command = ffmpeg(video);
      command.on('start', function() { seen.push('start'); });
      command.on('end', function() { seen.push('end'); });
      await command.run({ to: this.out });

      assert.deepStrictEqual(seen, ['start', 'end']);
    });

    it('should reject instead of throwing when there is no output', async function() {
      await assert.rejects(ffmpeg(video).run({}), /No output specified/);
    });

    it('should reject when the target is missing', async function() {
      await assert.rejects(ffmpeg(video).run({ to: undefined }), /Invalid output/);
    });

    it('should reject when ffmpeg cannot be started', async function() {
      var command = ffmpeg({ source: video, cwd: path.join(this.dir, 'missing') });
      await assert.rejects(command.run({ to: this.out }), { code: 'ENOENT' });
    });

    it('should reject without needing an error listener', async function() {
      await assert.rejects(ffmpeg('missing.avi').run({ to: this.out }), /No such file/);
    });

    it('should also call error listeners', async function() {
      var seen;
      var command = ffmpeg('missing.avi').on('error', function(err) { seen = err; });
      await assert.rejects(command.run({ to: this.out }), function(err) { return err === seen; });
    });

    it('should reject when the input stream fails, after ffmpeg has stopped', async function() {
      var input = new stream.PassThrough();
      var command = ffmpeg(input).inputFormat('avi');
      var proc;
      command.on('start', function() {
        proc = command.ffmpegProc;
        setImmediate(function() { input.destroy(new Error('disk on fire')); });
      });

      await assert.rejects(command.run({ to: this.out }), /Input stream error: disk on fire/);
      assert(hasExited(proc));
    });

    it('should reject on timeout, after ffmpeg has stopped', async function() {
      var command = endless();
      var proc;
      command.options.timeout = 0.5;
      command.on('start', function() { proc = command.ffmpegProc; });

      await assert.rejects(command.run({ to: this.out }), /timeout/);
      assert(hasExited(proc));
    });
  });

  describe('run() without options', function() {
    it('should return the command, whatever else it is given', function(done) {
      var command = ffmpeg(video).output(this.out).on('error', done).on('end', function() { done(); });
      assert.strictEqual(command.run(function() {}), command);
    });

    it('should still throw when there is no output', function() {
      assert.throws(function() { ffmpeg(video).run(); }, /No output specified/);
    });
  });

  describe('Cancelling', function() {
    it('should stop ffmpeg and reject with the reason', async function() {
      var controller = new AbortController();
      var command = endless();
      var proc;
      command.on('start', function() {
        proc = command.ffmpegProc;
        setTimeout(function() { controller.abort(); }, 300);
      });

      await assert.rejects(command.run({ to: this.out, signal: controller.signal }), { name: 'AbortError' });
      assert(hasExited(proc));
    });

    it('should reject with a custom reason', async function() {
      var reason = new Error('user left');
      var controller = new AbortController();
      var command = endless().on('start', function() { controller.abort(reason); });

      await assert.rejects(command.run({ to: this.out, signal: controller.signal }), function(err) {
        return err === reason;
      });
    });

    it('should reject even when the reason is empty', async function() {
      var controller = new AbortController();
      var command = endless().on('start', function() { controller.abort(null); });

      await assert.rejects(command.run({ to: this.out, signal: controller.signal }), { name: 'AbortError' });
    });

    it('should stop waiting for an output stream', async function() {
      var controller = new AbortController();
      var stuck = new stream.Writable({
        write: function(chunk, encoding, cb) { cb(); },
        final: function() {}
      });
      var command = ffmpeg(video).format('avi').on('end', function() { controller.abort(); });

      await assert.rejects(command.run({ to: stuck, signal: controller.signal }), { name: 'AbortError' });
    });

    it('should not start ffmpeg when already cancelled', async function() {
      var started = false;
      var command = endless().on('start', function() { started = true; });

      await assert.rejects(command.run({ to: this.out, signal: AbortSignal.abort() }), { name: 'AbortError' });
      await new Promise(function(resolve) { setTimeout(resolve, 500); });
      assert.strictEqual(started, false);
    });

    it('should not start ffmpeg when cancelled while preparing', async function() {
      var started = false;
      var controller = new AbortController();
      var command = endless().on('start', function() { started = true; });
      var promise = command.run({ to: this.out, signal: controller.signal });
      controller.abort();

      await assert.rejects(promise, { name: 'AbortError' });
      await new Promise(function(resolve) { setTimeout(resolve, 500); });
      assert.strictEqual(started, false);
    });

    it('should leave no listener on the signal', async function() {
      var signal = new AbortController().signal;
      await ffmpeg(video).run({ to: this.out, signal: signal });
      assert.strictEqual(events.getEventListeners(signal, 'abort').length, 0);
    });
  });

  describe('Errors', function() {
    it('should include the exit code and what ffmpeg said', async function() {
      await assert.rejects(ffmpeg('missing.avi').run({ to: this.out }), function(err) {
        assert(err.exitCode > 0);
        assert.strictEqual(err.signal, null);
        assert.match(err.stderr, /missing\.avi/);
        return true;
      });
    });

    it('should give the real reason in the message', async function() {
      var command = ffmpeg(video).videoCodec('flv');
      await assert.rejects(command.run({ to: path.join(this.dir, 'out.webm') }), function(err) {
        assert.match(err.message, /^ffmpeg exited with code \d+: /);
        assert.match(err.message, /Conversion failed!/);
        assert.match(err.message, /\[webm\] Only VP8 or VP9/);
        return true;
      });
    });

    it('should give the same details to error listeners', function(done) {
      ffmpeg(video).videoFilters('nosuchfilter').on('error', function(err, stdout, stderr) {
        assert.match(err.message, /No such filter: 'nosuchfilter'/);
        assert.strictEqual(err.stderr, stderr);
        done();
      }).save(this.out);
    });
  });
});
