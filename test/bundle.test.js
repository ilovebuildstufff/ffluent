'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');

// Loads ffluent as in an ES module made by a bundler: without __dirname, and without the files next to it
function loadBundled() {
  var modules = {};

  function load(file) {
    if (!modules[file]) {
      var module = modules[file] = { exports: {} };
      var run = new Function('require', 'module', 'exports', fs.readFileSync(file, 'utf8'));
      run(function(id) {
        if (path.isAbsolute(id)) {
          throw new Error('Could not dynamically require "' + id + '"');
        }
        return id.charAt(0) === '.' ? load(path.join(path.dirname(file), id + '.js')) : require(id);
      }, module, module.exports);
    }
    return modules[file].exports;
  }

  return load(path.join(__dirname, '..', 'lib', 'fluent-ffmpeg.js'));
}

describe('Bundled into an ES module', function() {
  it('should create a command', function() {
    assert(loadBundled()('in.avi')._getArguments().indexOf('in.avi') !== -1);
  });

  ['divx', 'flashvideo', 'podcast'].forEach(function(name) {
    it('should include the ' + name + ' preset', function() {
      var expected = require('../index')('in.avi').preset(name)._getArguments();
      assert.deepStrictEqual(loadBundled()('in.avi').preset(name)._getArguments(), expected);
    });
  });

  it('should report a preset that does not exist', function() {
    assert.throws(function() { loadBundled()('in.avi').preset('nope'); }, /preset .*nope could not be loaded/);
  });
});
