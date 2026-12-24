import type { Readable, Writable } from 'stream';
import fs = require('fs');
import path = require('path');
import stream = require('stream');
import tempFiles = require('./temp-files');

/*
 *! MP4 and MOV files in a stream
 *
 * Most programs write the index of these files (the 'moov' box) at the end, after the data (the 'mdat' box).  ffmpeg
 * needs the index first, and can't go back in a stream.  So when the data comes first, this keeps everything in a
 * temporary file, and then passes it on with the index at the beginning.
 */

// Boxes that a file can start with
var firstBoxes = ['ftyp', 'wide', 'free', 'skip', 'mdat'];

// Boxes on the way to the positions of the data
var parentBoxes = ['trak', 'mdia', 'minf', 'stbl'];

// Give up when neither the index nor the data comes after this many bytes
var maxHead = 1024 * 1024;

type Box = { type: string; start: number; body: number; end: number };


/**
 * Read the header of a box
 *
 * @param {Buffer} data data that starts with the header, 16 bytes are always enough
 * @param {Number} start position of the box
 * @param {Number} end end of the file or of the parent box, which a box can extend to
 * @return {Object|null} box, or null if this is not a valid one
 * @private
 */
function readBox(data: Buffer, start: number, end: number): Box | null {
  if (data.length < 8) {
    return null;
  }

  var size = data.readUInt32BE(0);
  var header = 8;

  if (size === 1 && data.length >= 16) {
    size = Number(data.readBigUInt64BE(8));
    header = 16;
  } else if (size === 0) {
    size = end - start;
  }

  return size < header ? null : {
    type: data.toString('latin1', 4, 8),
    start: start,
    body: start + header,
    end: start + size
  };
}


/**
 * Find out if the data comes before the index
 *
 * @param {Buffer} head first bytes of the stream
 * @return {Boolean|undefined} undefined if more bytes are needed
 * @private
 */
function isDataFirst(head: Buffer): boolean | undefined {
  var pos = 0;

  while (head.length >= pos + 8) {
    var type = head.toString('latin1', pos + 4, pos + 8);

    if (pos === 0 && firstBoxes.indexOf(type) === -1) {
      return false;
    }

    if (type === 'mdat' || type === 'moov' || type === 'moof') {
      return type === 'mdat';
    }

    if (head.readUInt32BE(pos) === 1 && head.length < pos + 16) {
      break;
    }

    var box = readBox(head.subarray(pos, pos + 16), pos, Infinity);
    if (!box || box.end > maxHead) {
      return false;
    }

    pos = box.end;
  }

  return undefined;
}


/**
 * Add a number to the positions of all data in front of the index
 *
 * @param {Buffer} moov index, which is changed
 * @param {Number} from only change positions from here on
 * @param {Number} to only change positions before this one
 * @param {Number} offset number to add
 * @return {Boolean} false if that is not possible
 * @private
 */
function movePositions(moov: Buffer, from: number, to: number, offset: number): boolean {
  function walk(start: number, end: number): boolean {
    for (var pos = start; pos + 8 <= end;) {
      var box = readBox(moov.subarray(pos, pos + 16), pos, end);

      if (!box || box.end > end) {
        return false;
      }

      if (box.type === 'cmov') {
        // Compressed
        return false;
      } else if (parentBoxes.indexOf(box.type) !== -1) {
        if (!walk(box.body, box.end)) {
          return false;
        }
      } else if (box.type === 'stco' || box.type === 'co64') {
        var size = box.type === 'stco' ? 4 : 8;
        var first = box.body + 8;

        if (first > box.end || first + moov.readUInt32BE(box.body + 4) * size > box.end) {
          return false;
        }

        var last = first + moov.readUInt32BE(box.body + 4) * size;
        for (var i = first; i < last; i += size) {
          var value = size === 4 ? moov.readUInt32BE(i) : Number(moov.readBigUInt64BE(i));

          if (value >= from && value < to) {
            value += offset;

            if (size === 8) {
              moov.writeBigUInt64BE(BigInt(value), i);
            } else if (value > 0xffffffff) {
              return false;
            } else {
              moov.writeUInt32BE(value, i);
            }
          }
        }
      }

      pos = box.end;
    }

    return true;
  }

  var root = readBox(moov, 0, moov.length);
  return !!root && walk(root.body, moov.length);
}


/**
 * Read a file, with the index at the beginning
 *
 * The file is passed on unchanged when it has no index, or one that is not understood.
 *
 * @param {String} file path
 * @private
 */
async function* readIndexFirst(file: string) {
  var handle = await fs.promises.open(file, 'r');

  try {
    var size = (await handle.stat()).size;
    var insertAt = 0;
    var moov: Buffer | undefined;
    var index: Box | undefined;

    for (var pos = 0; pos < size;) {
      var header = await handle.read(Buffer.alloc(16), 0, 16, pos);
      var box = readBox(header.buffer.subarray(0, header.bytesRead), pos, size);

      if (!box || box.end > size) {
        break;
      }

      if (box.type === 'ftyp' && pos === 0) {
        insertAt = box.end;
      } else if (box.type === 'moov') {
        index = box;
        break;
      }

      pos = box.end;
    }

    if (index) {
      moov = Buffer.alloc(index.end - index.start);
      await handle.read(moov, 0, moov.length, index.start);

      if (!movePositions(moov, insertAt, index.start, moov.length)) {
        moov = undefined;
      }
    }
  } finally {
    await handle.close();
  }

  async function* part(start: number, end: number) {
    if (end > start) {
      // 'end' is included
      yield* fs.createReadStream(file, { start: start, end: end - 1 });
    }
  }

  if (index && moov) {
    yield* part(0, insertAt);
    yield moov;
    yield* part(insertAt, index.start);
    yield* part(index.end, size);
  } else {
    yield* part(0, size);
  }
}


/**
 * Pipe a stream to ffmpeg, and put the index of MP4 files first
 *
 * All other data is passed on as it comes.
 *
 * @param {Readable} source input stream
 * @param {Writable} target stdin of ffmpeg
 * @param {Function} onError called when the temporary file can't be used
 * @private
 */
function pipe(source: Readable, target: Writable, onError: (err: Error) => void) {
  var head = Buffer.alloc(0);

  function stopReading() {
    source.pause();
    source.removeListener('data', onData);
    source.removeListener('end', onEnd);
    target.removeListener('close', stopReading);
  }

  function onEnd() {
    stopReading();
    target.end(head);
  }

  function onData(chunk: Buffer | string) {
    var isBinary = ArrayBuffer.isView(chunk);
    var dataFirst: boolean | undefined = false;

    if (isBinary) {
      head = head.length ? Buffer.concat([head, chunk as Buffer]) : Buffer.from(chunk as Buffer);
      dataFirst = isDataFirst(head);
    }

    if (dataFirst === undefined) {
      return;
    }

    stopReading();

    if (dataFirst) {
      pipeWithTempFile(source, target, head).catch(function(err) {
        // Without ffmpeg nobody needs the file any more
        if (!target.destroyed) {
          onError(err);
        }
      });
    } else {
      if (head.length) {
        target.write(head);
      }

      if (!isBinary) {
        target.write(chunk);
      }

      source.pipe(target);
    }
  }

  if (source.readableEnded) {
    target.end();
    return;
  }

  target.on('close', stopReading);
  source.on('end', onEnd);
  source.on('data', onData);
  source.resume();
}


async function pipeWithTempFile(source: Readable, target: Writable, head: Buffer) {
  var dir: string | undefined;

  try {
    dir = await tempFiles.createDir();
    var file = path.join(dir, 'input');

    if (target.destroyed) {
      return;
    }

    await new Promise<void>(function(resolve, reject) {
      var writer = fs.createWriteStream(file);

      // The stream is not destroyed when ffmpeg stops, as it could have other uses
      function stop() {
        source.unpipe(writer);
        source.pause();
        writer.destroy();
      }

      target.on('close', stop);
      writer.on('error', function(err) {
        stop();
        reject(err);
      });
      writer.on('close', function() {
        target.removeListener('close', stop);
        resolve();
      });

      writer.write(head);

      if (source.readableEnded) {
        writer.end();
      } else {
        source.pipe(writer);
      }
    });

    if (!target.destroyed) {
      await stream.promises.pipeline(readIndexFirst(file), target);
    }
  } finally {
    if (dir) {
      tempFiles.removeDir(dir);
    }
  }
}


export = { pipe, isDataFirst, movePositions };
