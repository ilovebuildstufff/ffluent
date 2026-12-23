import type { Callback } from './types';
import fs = require('fs');
import path = require('path');

/**
 * Find a program the way the system does
 *
 * Looks in each PATH directory.  On Windows, it looks in the current directory first and
 * tries the extensions listed in PATHEXT.
 *
 * @param {String} name program name, without directory or extension
 * @param {Function} callback callback with signature (err, path)
 * @private
 */
export = function which(name: string, callback: Callback<string>) {
  var isWindows = process.platform === 'win32';
  var directories = (process.env.PATH || '').split(path.delimiter);
  var extensions = [''];

  if (isWindows) {
    directories.unshift(process.cwd());
    extensions = (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';');
  }

  var candidates: string[] = [];
  directories.forEach(function(directory) {
    directory = directory.replace(/^"(.*)"$/, '$1');
    extensions.forEach(function(extension) {
      candidates.push(path.join(directory, name + extension));
    });
  });

  function tryNext(): void {
    const candidate = candidates.shift();
    if (!candidate) {
      var error: NodeJS.ErrnoException = new Error('not found: ' + name);
      error.code = 'ENOENT';
      return callback(error, '');
    }

    fs.stat(candidate, function(err, stats) {
      if (err || !stats.isFile()) {
        return tryNext();
      }

      // On Windows the extension already tells that the file is a program
      fs.access(candidate, isWindows ? fs.constants.F_OK : fs.constants.X_OK, function(err) {
        if (err) {
          tryNext();
        } else {
          callback(null, candidate);
        }
      });
    });
  }

  tryNext();
};
