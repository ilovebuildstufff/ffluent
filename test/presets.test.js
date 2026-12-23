'use strict';

var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var stream = require('stream');
var ffmpeg = require('../index');

var video = path.join(__dirname, 'assets', 'testvideo-43.avi');

describe('Presets', function() {
  this.timeout(20000);

  beforeEach(function() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffluent-'));
  });

  afterEach(function() {
    fs.rmSync(this.dir, { recursive: true });
  });

  it('should convert with the podcast preset', async function() {
    var out = path.join(this.dir, 'out.m4v');
    await ffmpeg(video).preset('podcast').run({ to: out });
    assert(fs.statSync(out).size > 0);
  });

  it('should convert to a stream with the flashvideo preset', async function() {
    var size = 0;
    var target = new stream.Writable({
      write: function(chunk, encoding, cb) { size += chunk.length; cb(); }
    });
    await ffmpeg(video).preset('flashvideo').run({ to: target });
    assert(size > 0);
  });

  it('should report that flvtool2 and flvmeta are missing', async function() {
    var command = ffmpeg(video).preset('flashvideo');
    command._getFlvtoolPath = function(cb) { cb(null, ''); };
    await assert.rejects(command.run({ to: path.join(this.dir, 'out.flv') }), /Cannot find flvmeta or flvtool2/);
  });
});
