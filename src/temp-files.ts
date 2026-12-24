import type { Input } from './types';
import fs = require('fs');
import os = require('os');
import path = require('path');
import { pipeline } from 'stream/promises';

/*
 *! Temporary files, for inputs and outputs that are only in memory
 */

// Virus scanners and a process that is just stopping can keep files open on Windows
var retries = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };


/**
 * Create a directory that only the current user can read
 *
 * @return {Promise<String>} path
 * @private
 */
function createDir() {
  return fs.promises.mkdtemp(path.join(os.tmpdir(), 'ffluent-'));
}


/**
 * Remove a directory with everything in it
 *
 * This is done right away if possible, because many programs end as soon as a command has finished.
 *
 * @param {String} dir path
 * @private
 */
function removeDir(dir: string) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch(e) {
    fs.rm(dir, retries, function() {});
  }
}


/**
 * Get the path of a file with the data of an input, and create it if necessary
 *
 * Call release() once for every call, also when this fails.
 *
 * @param {Object} input input with a Uint8Array, or a stream that will be read completely
 * @return {Promise<String>} path
 * @private
 */
function acquire(input: Input): Promise<string> {
  if (!input.temp) {
    var temp: NonNullable<Input['temp']> = input.temp = {
      users: 0,
      ready: createDir().then(async function(dir) {
        var file = path.join(dir, 'input');
        temp.dir = dir;

        if (ArrayBuffer.isView(input.source)) {
          await fs.promises.writeFile(file, input.source);
        } else {
          await pipeline(input.source as NodeJS.ReadableStream, fs.createWriteStream(file));
        }

        temp.path = file;
        return file;
      })
    };
  }

  input.temp.users++;
  return input.temp.ready;
}


/**
 * Remove the file of an input when nothing uses it any more
 *
 * @param {Object} input input
 * @private
 */
function release(input: Input) {
  var temp = input.temp!;

  if (--temp.users) {
    return;
  }

  delete input.temp;

  function remove() {
    if (temp.dir) {
      removeDir(temp.dir);
    }
  }

  if (temp.path) {
    remove();
  } else {
    // Still being written, or failed
    temp.ready.then(remove, remove);
  }
}


export = { createDir, removeDir, acquire, release };
