/*jshint node:true*/
/*global describe,it*/
'use strict';

var assert = require('assert');
var flow = require('../lib/flow');

describe('Flow helpers', function() {
  describe('waterfall', function() {
    it('should pass the results of each task to the next one', function(done) {
      flow.waterfall([
        function(cb) { cb(null, 1, 2); },
        function(a, b, cb) { cb(null, a + b); },
        function(sum, cb) { cb(null, sum, 'x'); }
      ], function(err, sum, x) {
        assert.ok(!err);
        assert.strictEqual(sum, 3);
        assert.strictEqual(x, 'x');
        done();
      });
    });

    it('should never start synchronously', function(done) {
      // Users rely on this to add event listeners after calling save()
      var started = false;
      flow.waterfall([function(cb) { started = true; cb(); }], done);
      assert.strictEqual(started, false);
    });

    it('should stop at the first error', function(done) {
      var error = new Error('stop');
      flow.waterfall([
        function(cb) { cb(error); },
        function() { assert.fail('should not run'); }
      ], function(err) {
        assert.strictEqual(err, error);
        setImmediate(done);
      });
    });

    it('should report only one error', function(done) {
      var calls = 0;
      flow.waterfall([
        function(cb) { cb(new Error('one')); cb(new Error('two')); },
        function() { assert.fail('should not run'); }
      ], function() { calls++; });
      setTimeout(function() {
        assert.strictEqual(calls, 1);
        done();
      }, 20);
    });
  });

  describe('each', function() {
    it('should run for every item and wait for all of them', function(done) {
      var seen = [];
      flow.each([3, 1, 2], function(item, cb) {
        setTimeout(function() { seen.push(item); cb(); }, item * 5);
      }, function(err) {
        assert.ok(!err);
        assert.deepStrictEqual(seen.sort(), [1, 2, 3]);
        done();
      });
    });

    it('should report only the first error', function(done) {
      var errors = [];
      flow.each([1, 2], function(item, cb) { cb(new Error('' + item)); }, function(err) {
        errors.push(err.message);
      });
      assert.deepStrictEqual(errors, ['1']);
      done();
    });
  });
});
