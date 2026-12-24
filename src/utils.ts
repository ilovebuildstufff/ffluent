import childProcess = require('child_process');
import os = require('os');
import path = require('path');
import { types } from 'util';
import type { Socket } from 'net';
import type { FilterSpecification } from '../index';
import type { ArgList, Callback, Command, LinesRing } from './types';
import which = require('./which');

type CodecInput = {
  format: string;
  audio: string;
  audio_details?: string[];
  video: string;
  video_details?: string[];
  duration: string;
};

type CodecsState = { inputStack?: CodecInput[]; inputIndex?: number; inInput?: boolean };

type Progress = {
  frames: number;
  currentFps: number;
  currentKbps: number;
  targetSize: number;
  timemark: string;
  percent?: number;
};

var isWindows = os.platform().match(/win(32|64)/);

// Signals that end a process on Windows, which has no real signals
var windowsKillSignals = ['SIGKILL', 'SIGTERM', 'SIGINT', 'SIGQUIT'];

// Signals of the processes that taskkill stops, because it makes them exit with code 1 instead
var killSignals = new WeakMap<childProcess.ChildProcess, NodeJS.Signals>();

// Start times of processes
var startTimes = new WeakMap<childProcess.ChildProcess, number>();

var nlRegexp = /\r\n|\r|\n/g;
var streamRegexp = /^\[?(.*?)\]?$/;
var filterEscapeRegexp = /[,]/;
var whichCache: Record<string, string> = {};

/**
 * Parse progress line from ffmpeg stderr
 *
 * @param {String} line progress line
 * @return progress object
 * @private
 */
function parseProgressLine(line: string) {
  var progress: Record<string, string> = {};

  // Remove all spaces after = and trim
  line  = line.replace(/=\s+/g, '=').trim();
  var progressParts = line.split(' ');

  // Split every progress part by "=" to get key and value
  for(var i = 0; i < progressParts.length; i++) {
    var progressSplit = progressParts[i].split('=', 2);
    var key = progressSplit[0];
    var value = progressSplit[1];

    // This is not a progress line
    if(typeof value === 'undefined')
      return null;

    progress[key] = value;
  }

  return progress;
}


var utils = {
  isWindows: isWindows,

  // Directory of the presets that come with ffluent.  ES modules made by a bundler have no __dirname.
  defaultPresets: path.join(typeof __dirname === 'undefined' ? '' : __dirname, 'presets'),

  streamRegexp: streamRegexp,


  /**
   * Remember that a process has just been started, for killProcess()
   *
   * @param {ChildProcess} proc process
   * @private
   */
  processStarted: function(proc: childProcess.ChildProcess) {
    startTimes.set(proc, Date.now());
  },


  /**
   * Send a signal to a process
   *
   * On Windows, Chocolatey and Scoop install a small launcher that starts the real ffmpeg.  Stopping only the
   * launcher would leave ffmpeg running, so this also stops the processes that it has started.
   *
   * @param {ChildProcess} proc process
   * @param {String} [signal='SIGTERM'] signal name
   * @private
   */
  killProcess: function(proc: childProcess.ChildProcess, signal: NodeJS.Signals = 'SIGTERM') {
    var hasExited = proc.exitCode !== null || proc.signalCode !== null;

    if (!isWindows || !proc.pid || hasExited || windowsKillSignals.indexOf(signal) === -1) {
      proc.kill(signal);
      return;
    }

    var killTree = function() {
      clearTimeout(timer);
      if (proc.stderr) {
        proc.stderr.removeListener('data', killTree);
      }

      if (proc.exitCode !== null || proc.signalCode !== null) {
        return;
      }

      killSignals.set(proc, signal);

      var taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
      var killer = childProcess.spawn(taskkill, ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });

      // Does nothing when the process has already stopped
      killer.on('error', function() { proc.kill(signal); });
      killer.on('exit', function() { proc.kill(signal); });
    };

    // taskkill misses a process that starts while it runs.  Output shows that the real ffmpeg has started, and one
    // that is told to print nothing has started after a second.
    var hasOutput = !proc.stderr || (proc.stderr as Socket).bytesRead > 0;
    var wait = hasOutput ? 0 : (startTimes.get(proc) || 0) + 1000 - Date.now();
    var timer: NodeJS.Timeout | undefined;

    if (wait > 0) {
      timer = setTimeout(killTree, wait);
      proc.stderr!.on('data', killTree);
      proc.on('exit', killTree);
    } else {
      killTree();
    }
  },


  /**
   * Get the signal that stopped a process
   *
   * @param {ChildProcess} proc process
   * @param {Number|null} code exit code
   * @param {String|null} signal signal from the 'exit' event
   * @return {String|null} signal name, or null when the process stopped by itself
   * @private
   */
  exitSignal: function(proc: childProcess.ChildProcess, code: number | null, signal: NodeJS.Signals | null) {
    return signal || (code === 1 && killSignals.get(proc)) || null;
  },


  /**
   * Check for data in memory
   *
   * This does not use 'instanceof', because test runners such as Jest have their own ArrayBuffer.
   *
   * @param {any} value
   * @return {Boolean} true for a Buffer, other typed arrays and an ArrayBuffer
   * @private
   */
  isData: function(value: unknown): value is NodeJS.ArrayBufferView | ArrayBuffer {
    return ArrayBuffer.isView(value) || types.isAnyArrayBuffer(value);
  },


  /**
   * Copy an object keys into another one
   *
   * @param {Object} source source object
   * @param {Object} dest destination object
   * @private
   */
  copy: function(source: object, dest: object) {
    Object.assign(dest, source);
  },


  /**
   * Create an argument list
   *
   * Returns a function that adds new arguments to the list.
   * It also has the following methods:
   * - clear() empties the argument list
   * - get() returns the argument list
   * - find(arg, count) finds 'arg' in the list and return the following 'count' items, or undefined if not found
   * - remove(arg, count) remove 'arg' in the list as well as the following 'count' items
   *
   * @private
   */
  args: function(): ArgList {
    var list: any[] = [];

    // Append argument(s) to the list
    var argfunc = function(...args: any[]) {
      if (args.length === 1 && Array.isArray(args[0])) {
        list = list.concat(args[0]);
      } else {
        list = list.concat(args);
      }
    } as ArgList;

    // Clear argument list
    argfunc.clear = function() {
      list = [];
    };

    // Return argument list
    argfunc.get = function() {
      return list;
    };

    // Find argument 'arg' in list, and if found, return an array of the 'count' items that follow it
    argfunc.find = function(arg, count) {
      var index = list.indexOf(arg);
      if (index !== -1) {
        return list.slice(index + 1, index + 1 + (count || 0));
      }
    };

    // Find argument 'arg' in list, and if found, remove it as well as the 'count' items that follow it
    argfunc.remove = function(arg, count) {
      var index = list.indexOf(arg);
      if (index !== -1) {
        list.splice(index, (count || 0) + 1);
      }
    };

    // Clone argument list
    argfunc.clone = function() {
      var cloned = utils.args();
      cloned(list);
      return cloned;
    };

    return argfunc;
  },


  /**
   * Generate filter strings
   *
   * @param {String[]|Object[]} filters filter specifications. When using objects,
   *   each must have the following properties:
   * @param {String} filters.filter filter name
   * @param {String|Array} [filters.inputs] (array of) input stream specifier(s) for the filter,
   *   defaults to ffmpeg automatically choosing the first unused matching streams
   * @param {String|Array} [filters.outputs] (array of) output stream specifier(s) for the filter,
   *   defaults to ffmpeg automatically assigning the output to the output file
   * @param {Object|String|Array} [filters.options] filter options, can be omitted to not set any options
   * @return String[]
   * @private
   */
  makeFilterStrings: function(filters: Array<string | FilterSpecification>): string[] {
    return filters.map(function(filterSpec) {
      if (typeof filterSpec === 'string') {
        return filterSpec;
      }

      var filterString = '';

      // Filter string format is:
      // [input1][input2]...filter[output1][output2]...
      // The 'filter' part can optionaly have arguments:
      //   filter=arg1:arg2:arg3
      //   filter=arg1=v1:arg2=v2:arg3=v3

      // Add inputs
      if (Array.isArray(filterSpec.inputs)) {
        filterString += filterSpec.inputs.map(function(streamSpec) {
          return streamSpec.replace(streamRegexp, '[$1]');
        }).join('');
      } else if (typeof filterSpec.inputs === 'string') {
        filterString += filterSpec.inputs.replace(streamRegexp, '[$1]');
      }

      // Add filter
      filterString += filterSpec.filter;

      // Add options
      if (filterSpec.options) {
        if (typeof filterSpec.options === 'string' || typeof filterSpec.options === 'number') {
          // Option string
          filterString += '=' + filterSpec.options;
        } else if (Array.isArray(filterSpec.options)) {
          // Option array (unnamed options)
          filterString += '=' + filterSpec.options.map(function(option: any) {
            if (typeof option === 'string' && option.match(filterEscapeRegexp)) {
              return '\'' + option + '\'';
            } else {
              return option;
            }
          }).join(':');
        } else if (Object.keys(filterSpec.options).length) {
          // Option object (named options)
          filterString += '=' + Object.keys(filterSpec.options).map(function(option) {
            var value = filterSpec.options[option];

            if (typeof value === 'string' && value.match(filterEscapeRegexp)) {
              value = '\'' + value + '\'';
            }

            return option + '=' + value;
          }).join(':');
        }
      }

      // Add outputs
      if (Array.isArray(filterSpec.outputs)) {
        filterString += filterSpec.outputs.map(function(streamSpec) {
          return streamSpec.replace(streamRegexp, '[$1]');
        }).join('');
      } else if (typeof filterSpec.outputs === 'string') {
        filterString += filterSpec.outputs.replace(streamRegexp, '[$1]');
      }

      return filterString;
    });
  },


  /**
   * Search for an executable
   *
   * Uses 'which' or 'where' depending on platform
   *
   * @param {String} name executable name
   * @param {Function} callback callback with signature (err, path)
   * @private
   */
  which: function(name: string, callback: Callback<string>) {
    if (name in whichCache) {
      return callback(null, whichCache[name]);
    }

    which(name, function(err, result){
      if (err) {
        // Treat errors as not found
        return callback(null, whichCache[name] = '');
      }
      callback(null, whichCache[name] = result);
    });
  },


  /**
   * Convert a [[hh:]mm:]ss[.xxx] timemark into seconds
   *
   * @param {String} timemark timemark string
   * @return Number
   * @private
   */
  timemarkToSeconds: function(timemark: string | number): number {
    if (typeof timemark === 'number') {
      return timemark;
    }

    if (timemark.indexOf(':') === -1 && timemark.indexOf('.') >= 0) {
      return Number(timemark);
    }

    var parts = timemark.split(':');

    // add seconds
    var secs = Number(parts.pop());

    if (parts.length) {
      // add minutes
      secs += Number(parts.pop()) * 60;
    }

    if (parts.length) {
      // add hours
      secs += Number(parts.pop()) * 3600;
    }

    return secs;
  },


  /**
   * Extract codec data from ffmpeg stderr and emit 'codecData' event if appropriate
   * Call it with an initially empty codec object once with each line of stderr output until it returns true
   *
   * @param {FfmpegCommand} command event emitter
   * @param {String} stderrLine ffmpeg stderr output line
   * @param {Object} codecObject object used to accumulate codec data between calls
   * @return {Boolean} true if codec data is complete (and event was emitted), false otherwise
   * @private
   */
  extractCodecData: function(command: Command, stderrLine: string, codecsObject: CodecsState): boolean {
    var inputPattern = /Input #[0-9]+, ([^ ]+),/;
    var durPattern = /Duration\: ([^,]+)/;
    var audioPattern = /Audio\: (.*)/;
    var videoPattern = /Video\: (.*)/;

    var inputStack = codecsObject.inputStack = codecsObject.inputStack || [];
    var inputIndex = codecsObject.inputIndex = codecsObject.inputIndex ?? -1;
    var inInput = codecsObject.inInput = codecsObject.inInput || false;

    var format, dur, audio, video, details;

    if (format = stderrLine.match(inputPattern)) {
      inInput = codecsObject.inInput = true;
      inputIndex = codecsObject.inputIndex = inputIndex + 1;

      inputStack[inputIndex] = { format: format[1], audio: '', video: '', duration: '' };
    } else if (inInput && (dur = stderrLine.match(durPattern))) {
      inputStack[inputIndex].duration = dur[1];
    } else if (inInput && (audio = stderrLine.match(audioPattern))) {
      details = audio[1].split(', ');
      inputStack[inputIndex].audio = details[0];
      inputStack[inputIndex].audio_details = details;
    } else if (inInput && (video = stderrLine.match(videoPattern))) {
      details = video[1].split(', ');
      inputStack[inputIndex].video = details[0];
      inputStack[inputIndex].video_details = details;
    } else if (/Output #\d+/.test(stderrLine)) {
      inInput = codecsObject.inInput = false;
    } else if (/Stream mapping:|Press (\[q\]|ctrl-c) to stop/.test(stderrLine)) {
      command.emit('codecData', ...inputStack);
      return true;
    }

    return false;
  },


  /**
   * Extract progress data from ffmpeg stderr and emit 'progress' event if appropriate
   *
   * @param {FfmpegCommand} command event emitter
   * @param {String} stderrLine ffmpeg stderr data
   * @private
   */
  extractProgress: function(command: Command, stderrLine: string) {
    var progress = parseProgressLine(stderrLine);

    if (progress) {
      // build progress report object
      var ret: Progress = {
        frames: parseInt(progress.frame, 10),
        currentFps: parseInt(progress.fps, 10),
        currentKbps: progress.bitrate ? parseFloat(progress.bitrate.replace('kbits/s', '')) : 0,
        targetSize: parseInt(progress.size || progress.Lsize, 10),
        timemark: progress.time
      };

      // calculate percent progress using duration
      if (command._ffprobeData && command._ffprobeData.format && command._ffprobeData.format.duration) {
        var duration = Number(command._ffprobeData.format.duration);
        if (!isNaN(duration)) {
          var part = utils.partDuration(command, duration);
          ret.percent = (utils.timemarkToSeconds(ret.timemark) / (part || duration)) * 100;

          // The last frame can end a little after the requested time
          if (part && ret.percent > 100) {
            ret.percent = 100;
          }
        }
      }
      command.emit('progress', ret);
    }
  },


  /**
   * Get the duration of the output when a command only uses a part of the input
   *
   * @param {FfmpegCommand} command
   * @param {Number} duration duration of the first input
   * @return {Number|null} duration in seconds, or null when the whole input is used or when this is not known
   * @private
   */
  partDuration: function(command: Command, duration: number): number | null {
    // Get the last value of a time option, or undefined when it is not set
    function time(args: any[], name: string) {
      var index = args.lastIndexOf(name);
      return index === -1 ? undefined : utils.timemarkToSeconds(args[index + 1]);
    }

    function cut(available: number, args: any[]) {
      var start = time(args, '-ss') || 0;
      var length = time(args, '-t');
      var end = time(args, '-to');

      if (length === undefined && end !== undefined) {
        length = end - start;
      }

      return Math.min(available - start, length === undefined ? Infinity : length);
    }

    // These change what the times mean, or make the output longer than the input
    var inputArgs = command._inputs[0].options.get();
    var isUnusual = ['-sseof', '-loop', '-stream_loop', '-itsoffset', '-copyts'].some(function(name) {
      return inputArgs.concat(command._global.get()).indexOf(name) !== -1;
    });

    if (isUnusual || command._inputs.length > 1) {
      return null;
    }

    // ffmpeg reports the time of the output that has got furthest
    var available = cut(duration, inputArgs);
    var longest = Math.max(...command._outputs.map(function(output) {
      return cut(available, output.options.get());
    }));

    return longest > 0 && longest < duration ? longest : null;
  },


  /**
   * Extract error message(s) from ffmpeg stderr
   *
   * @param {String} stderr ffmpeg stderr data
   * @return {String}
   * @private
   */
  extractError: function(stderr: string) {
    // Only return the last stderr lines that don't start with a space or a square bracket
    return stderr.split(nlRegexp).reduce(function(messages: string[], message) {
      if (message.charAt(0) === ' ' || message.charAt(0) === '[') {
        return [];
      } else {
        messages.push(message);
        return messages;
      }
    }, []).join('\n');
  },


  /**
   * Extract the messages from ffmpeg's components, which often have the reason of an error
   *
   * Current ffmpeg versions often end with only 'Conversion failed!'.  Some print other lines between the
   * messages, so this goes back to the last line of the information about inputs and outputs.
   *
   * @param {String} stderr ffmpeg stderr data
   * @return {String} up to 10 lines, each one after a line break, without the memory addresses
   * @private
   */
  extractDetails: function(stderr: string) {
    var lines = stderr.split(nlRegexp);
    var details: string[] = [];

    for (var i = lines.length - 1; i >= 0 && details.length < 10; i--) {
      if (lines[i].charAt(0) === ' ' || lines[i].indexOf('Press [q]') === 0) {
        break;
      }

      if (lines[i].charAt(0) === '[') {
        details.unshift('\n' + lines[i].replace(/ @ (0x)?[0-9a-f]+\]/g, ']'));
      }
    }

    return details.join('');
  },


  /**
   * Creates a line ring buffer object with the following methods:
   * - append(str) : appends a string or buffer
   * - get() : returns the whole string
   * - close() : prevents further append() calls and does a last call to callbacks
   * - callback(cb) : calls cb for each line (incl. those already in the ring)
   *
   * @param {Number} maxLines maximum number of lines to store (<= 0 for unlimited)
   */
  linesRing: function(maxLines: number): LinesRing {
    var cbs: Array<(line: string) => void> = [];
    var lines: string[] = [];
    var current: string | null = null;
    var closed = false
    var max = maxLines - 1;

    function emit(line: string) {
      cbs.forEach(function(cb) { cb(line); });
    }

    return {
      callback: function(cb) {
        lines.forEach(function(l) { cb(l); });
        cbs.push(cb);
      },

      append: function(str) {
        if (closed) return;
        if (!str || str.length === 0) return;

        var newLines = ('' + str).split(nlRegexp);

        if (newLines.length === 1) {
          if (current !== null) {
            current = current + newLines.shift()!;
          } else {
            current = newLines.shift()!;
          }
        } else {
          if (current !== null) {
            current = current + newLines.shift()!;
            emit(current);
            lines.push(current);
          }

          current = newLines.pop()!;

          newLines.forEach(function(l) {
            emit(l);
            lines.push(l);
          });

          if (max > -1 && lines.length > max) {
            lines.splice(0, lines.length - max);
          }
        }
      },

      get: function() {
        if (current !== null) {
          return lines.concat([current]).join('\n');
        } else {
          return lines.join('\n');
        }
      },

      close: function() {
        if (closed) return;

        if (current !== null) {
          emit(current);
          lines.push(current);

          if (max > -1 && lines.length > max) {
            lines.shift();
          }

          current = null;
        }

        closed = true;
      }
    };
  }
};

export = utils;
