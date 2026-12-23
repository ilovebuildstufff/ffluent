/*jshint node:true*/
/*global describe,it*/
'use strict';

var Ffmpeg = require('../index'),
  path = require('path'),
  assert = require('assert'),
  PassThrough = require('stream').PassThrough;

var testfile = path.join(__dirname, 'assets', 'testvideo-43.avi');

// New versions of ffmpeg only know -fps_mode, old ones only know -vsync
describe('The -vsync option', function() {
  // Calls back with the arguments for an ffmpeg that knows -vsync or not
  function prepare(command, hasVsync, cb) {
    var checks = 0;
    command._hasVsync = function(callback) {
      checks++;
      callback(null, hasVsync);
    };
    command._prepare(function(err, args) {
      cb(err, args, checks);
    });
  }

  function outputs(command) {
    return command.output('one.mp4').outputOptions('-an').output('two.mp4').outputOptions('-sn');
  }

  it('should stay when ffmpeg knows it', function(done) {
    prepare(new Ffmpeg('in.avi').outputOptions('-vsync', '0').output('out.mp4'), true, function(err, args) {
      assert.deepStrictEqual(args, ['-i', 'in.avi', '-y', '-vsync', '0', 'out.mp4']);
      done(err);
    });
  });

  it('should become -fps_mode when ffmpeg does not know it', function(done) {
    prepare(new Ffmpeg('in.avi').outputOptions('-an', '-vsync', 'cfr', '-sn').output('out.mp4'), false, function(err, args) {
      assert.deepStrictEqual(args, ['-i', 'in.avi', '-y', '-fps_mode', 'cfr', '-an', '-sn', 'out.mp4']);
      done(err);
    });
  });

  [['-1', 'auto'], ['0', 'passthrough'], ['1', 'cfr'], ['2', 'vfr'], [0, 'passthrough'], ['vfr', 'vfr']].forEach(function(value) {
    it('should translate the value ' + JSON.stringify(value[0]), function(done) {
      prepare(new Ffmpeg('in.avi').outputOptions(['-vsync', value[0]]).output('out.mp4'), false, function(err, args) {
        assert.deepStrictEqual(args, ['-i', 'in.avi', '-y', '-fps_mode', value[1], 'out.mp4']);
        done(err);
      });
    });
  });

  it('should apply to all outputs, wherever it was', function(done) {
    prepare(outputs(new Ffmpeg('in.avi').inputOptions('-vsync 2')), false, function(err, args) {
      assert.deepStrictEqual(args, ['-i', 'in.avi', '-y',
        '-fps_mode', 'vfr', '-an', 'one.mp4', '-fps_mode', 'vfr', '-sn', 'two.mp4']);
      done(err);
    });
  });

  it('should use the last value', function(done) {
    prepare(outputs(new Ffmpeg('in.avi').inputOptions('-vsync 2')).outputOptions('-vsync 0'), false, function(err, args) {
      assert.deepStrictEqual(args, ['-i', 'in.avi', '-y',
        '-fps_mode', 'passthrough', '-an', 'one.mp4', '-fps_mode', 'passthrough', '-sn', 'two.mp4']);
      done(err);
    });
  });

  it('should not change the command itself', function(done) {
    var command = new Ffmpeg('in.avi').outputOptions('-vsync 0').output('out.mp4');
    prepare(command, false, function(err) {
      assert.deepStrictEqual(command._getArguments(), ['-i', 'in.avi', '-y', '-vsync', '0', 'out.mp4']);
      done(err);
    });
  });

  it('should only be checked when it is used', function(done) {
    prepare(new Ffmpeg('in.avi').output('out.mp4'), false, function(err, args, checks) {
      assert.strictEqual(checks, 0);
      assert.deepStrictEqual(args, ['-i', 'in.avi', '-y', 'out.mp4']);
      done(err);
    });
  });

  it('should work with the installed ffmpeg', async function() {
    var starts = [];
    var command = new Ffmpeg(testfile).noAudio().frames(5).outputOptions('-vsync', '0').format('avi')
      .on('start', function(line) { starts.push(line); });
    await command.run({ to: new PassThrough().resume() });
    assert.match(starts[0], /-vsync 0|-fps_mode passthrough/);
  });

  describe('check', function() {
    // Another path each time, because the answer is remembered per path
    var paths = 0;
    function command(error, stderr) {
      var cmd = new Ffmpeg();
      var ffmpegPath = 'ffmpeg-' + paths++;
      cmd.calls = [];
      cmd._getFfmpegPath = function(cb) { cb(null, ffmpegPath); };
      cmd._spawnFfmpeg = function(args, options, cb) {
        cmd.calls.push(args);
        cb(error, { get: function() { return ''; } }, stderr === undefined ? undefined : { get: function() { return stderr; } });
      };
      return cmd;
    }

    it('should find out that ffmpeg knows it, and remember that', function(done) {
      var cmd = command(null, 'ffmpeg version 4.4');
      cmd._hasVsync(function(err, first) {
        cmd._hasVsync(function(err2, second) {
          assert.deepStrictEqual([first, second], [true, true]);
          assert.strictEqual(cmd.calls.length, 1);
          done(err || err2);
        });
      });
    });

    it('should find out that ffmpeg does not know it', function(done) {
      command(new Error('ffmpeg exited with code 8'), "Unrecognized option 'vsync'.\nError splitting the argument list: Option not found")
        ._hasVsync(function(err, known) {
          assert.strictEqual(known, false);
          done(err);
        });
    });

    it('should not change anything after another error', function(done) {
      command(new Error('ffmpeg exited with code 1'), 'Something else')._hasVsync(function(err, known) {
        assert.strictEqual(known, true);
        command(new Error('spawn ENOENT'))._hasVsync(function(err2, known) {
          assert.strictEqual(known, true);
          done(err || err2);
        });
      });
    });
  });
});
