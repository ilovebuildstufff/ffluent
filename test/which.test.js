/*jshint node:true*/
/*global describe,it,beforeEach,afterEach*/
'use strict';

var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var which = require('../lib/which');

var isWindows = process.platform === 'win32';

describe('which', function() {
  var root, oldEnv, oldCwd;

  function addFile(name, mode) {
    var file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    fs.chmodSync(file, mode || 0o755);
    return file;
  }

  function check(expected, done) {
    which('ffx', function(err, found) {
      if (expected) {
        assert.ok(!err);
        assert.strictEqual(found.toLowerCase(), expected.toLowerCase());
      } else {
        assert.strictEqual(err.code, 'ENOENT');
      }
      done();
    });
  }

  beforeEach(function() {
    oldEnv = { PATH: process.env.PATH, PATHEXT: process.env.PATHEXT };
    oldCwd = process.cwd();
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ffluent-which-')));
    process.env.PATH = [path.join(root, 'missing'), path.join(root, 'one'), path.join(root, 'two')].join(path.delimiter);
  });

  afterEach(function() {
    process.chdir(oldCwd);
    Object.keys(oldEnv).forEach(function(key) {
      if (oldEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = oldEnv[key];
      }
    });
    fs.rmSync(root, { recursive: true });
  });

  it('should find the first match in the PATH', function(done) {
    var file = addFile(isWindows ? 'one/ffx.exe' : 'one/ffx');
    addFile(isWindows ? 'two/ffx.exe' : 'two/ffx');
    check(file, done);
  });

  it('should fail when there is no match', function(done) {
    check(null, done);
  });

  it('should skip directories', function(done) {
    fs.mkdirSync(path.join(root, isWindows ? 'one/ffx.exe' : 'one/ffx'), { recursive: true });
    check(addFile(isWindows ? 'two/ffx.exe' : 'two/ffx'), done);
  });

  (isWindows ? it.skip : it)('should skip files that are not executable', function(done) {
    addFile('one/ffx', 0o644);
    check(addFile('two/ffx'), done);
  });

  (isWindows ? it : it.skip)('should follow PATHEXT and ignore other files', function(done) {
    process.env.PATHEXT = '.COM;.EXE';
    addFile('one/ffx');
    addFile('one/ffx.txt');
    check(addFile('two/ffx.exe'), done);
  });

  (isWindows ? it : it.skip)('should look in the current directory first, like Windows', function(done) {
    addFile('one/ffx.exe');
    var file = addFile('here/ffx.exe');
    process.chdir(path.dirname(file));
    check(file, done);
  });

  (isWindows ? it : it.skip)('should accept quoted PATH entries', function(done) {
    process.env.PATH = '"' + path.join(root, 'with space') + '"';
    check(addFile('with space/ffx.exe'), done);
  });
});
