import type { DoneCallback } from './types';

/*
 *! Small replacements for the parts of the 'async' package this library needs
 */

type Next = (err?: Error | null, ...results: any[]) => void;

export = {
  /**
   * Run tasks one after the other, passing the results of each one to the next
   *
   * Every task starts in a new event loop turn, including the first one.  This is part of the
   * public behaviour: it lets users add event listeners after starting a command.
   *
   * @param {Function[]} tasks functions called with the previous results and a (err, ...results) callback
   * @param {Function} callback callback with signature (err, ...results)
   * @private
   */
  waterfall: function(tasks: Array<(...args: any[]) => void>, callback: (err: Error | null, ...results: any[]) => void) {
    var failed = false;

    function run(index: number, args: any[]) {
      setImmediate(function() {
        var next: Next = function(err, ...results) {
          if (err) {
            if (!failed) {
              failed = true;
              callback(err);
            }
            return;
          }

          if (index === tasks.length - 1) {
            callback(null, ...results);
          } else {
            run(index + 1, results);
          }
        };

        tasks[index](...args, next);
      });
    }

    run(0, []);
  },


  /**
   * Run a function on all items in parallel
   *
   * @param {Array} items items, there must be at least one
   * @param {Function} iterator function called with (item, callback)
   * @param {Function} callback callback with signature (err), called once
   * @private
   */
  each: function<T>(items: T[], iterator: (item: T, callback: DoneCallback) => void, callback: (err: Error | null) => void) {
    var remaining = items.length;
    var failed = false;

    items.forEach(function(item) {
      iterator(item, function(err) {
        if (failed) {
          return;
        }

        remaining--;
        if (err) {
          failed = true;
          callback(err);
        } else if (remaining === 0) {
          callback(null);
        }
      });
    });
  }
};
