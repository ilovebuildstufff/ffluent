import type { Readable, Writable } from 'stream';
import type Ffmpeg = require('../index');
import type { Callback, Command, DoneCallback, FfmpegError, Input, LinesRing, Output } from './types';

type StreamError = Error & { inputStreamError?: Error; outputStreamError?: Error };
import { spawn, type ChildProcess } from 'child_process';
import path = require('path');
import fs = require('fs');
import { finished } from 'stream';
import flow = require('./flow');
import mp4Stream = require('./mp4-stream');
import tempFiles = require('./temp-files');
import utils = require('./utils');

/*
 *! Processor methods
 */


/**
 * Run ffprobe asynchronously and store data in command
 *
 * @param {FfmpegCommand} command
 * @private
 */
function runFfprobe(command: Command) {
  const inputProbeIndex = 0;
  if (command._inputs[inputProbeIndex].isStream) {
    // Don't probe input streams as this will consume them
    return;
  }
  command.ffprobe(inputProbeIndex, function(err, data) {
    command._ffprobeData = data;
  });
}


// Numbers were allowed for -vsync, but not for -fps_mode
var fpsModes: Record<string, string> = { '-1': 'auto', '0': 'passthrough', '1': 'cfr', '2': 'vfr' };


function withoutVsync(args: any[]) {
  return args.filter(function(arg, i) {
    return arg !== '-vsync' && args[i - 1] !== '-vsync';
  });
}


// MP4 and similar formats can only be written to a stream in fragments.  delay_moov keeps sound and picture in sync.
var fragmentFormats = ['mp4', 'mov', 'ipod', '3gp', '3g2', 'psp', 'f4v'];

function fragmentOptions(output: Output) {
  var options = output.options.get().map(String);
  var isMp4 = fragmentFormats.indexOf(options[options.lastIndexOf('-f') + 1]) !== -1;
  var isSet = options.some(function(option, i) {
    return options[i - 1] === '-movflags' && /frag|empty_moov/.test(option);
  });

  return isMp4 && !isSet ? ['-movflags', '+frag_keyframe+empty_moov+delay_moov'] : [];
}


function outputStreamError(err: Error) {
  var reportingErr: StreamError = new Error('Output stream error: ' + err.message);
  reportingErr.outputStreamError = err;
  return reportingErr;
}


export = function(proto: Command) {
  /**
   * Emitted just after ffmpeg has been spawned.
   *
   * @event FfmpegCommand#start
   * @param {String} command ffmpeg command line
   */

  /**
   * Emitted when ffmpeg reports progress information
   *
   * @event FfmpegCommand#progress
   * @param {Object} progress progress object
   * @param {Number} progress.frames number of frames transcoded
   * @param {Number} progress.currentFps current processing speed in frames per second
   * @param {Number} progress.currentKbps current output generation speed in kilobytes per second
   * @param {Number} progress.targetSize current output file size
   * @param {String} progress.timemark current video timemark
   * @param {Number} [progress.percent] processing progress (may not be available depending on input)
   */

  /**
   * Emitted when ffmpeg outputs to stderr
   *
   * @event FfmpegCommand#stderr
   * @param {String} line stderr output line
   */

  /**
   * Emitted when ffmpeg reports input codec data
   *
   * @event FfmpegCommand#codecData
   * @param {Object} codecData codec data object
   * @param {String} codecData.format input format name
   * @param {String} codecData.audio input audio codec name
   * @param {String} codecData.audio_details input audio codec parameters
   * @param {String} codecData.video input video codec name
   * @param {String} codecData.video_details input video codec parameters
   */

  /**
   * Emitted when an error happens when preparing or running a command
   *
   * @event FfmpegCommand#error
   * @param {Error} error error object, with optional properties 'inputStreamError' / 'outputStreamError' for errors on their respective streams
   * @param {String|null} stdout ffmpeg stdout, unless outputting to a stream
   * @param {String|null} stderr ffmpeg stderr
   */

  /**
   * Emitted when a command finishes processing
   *
   * @event FfmpegCommand#end
   * @param {Array|String|null} [filenames|stdout] generated filenames when taking screenshots, ffmpeg stdout when not outputting to a stream, null otherwise
   * @param {String|null} stderr ffmpeg stderr
   */


  /**
   * Spawn an ffmpeg process
   *
   * The 'options' argument may contain the following keys:
   * - 'niceness': specify process niceness, ignored on Windows (default: 0)
   * - `cwd`: change working directory
   * - 'captureStdout': capture stdout and pass it to 'endCB' as its 2nd argument (default: false)
   * - 'stdoutLines': override command limit (default: use command limit)
   *
   * The 'processCB' callback, if present, is called as soon as the process is created and
   * receives a nodejs ChildProcess object.  It may not be called at all if an error happens
   * before spawning the process.
   *
   * The 'endCB' callback is called either when an error occurs or when the ffmpeg process finishes.
   *
   * @method FfmpegCommand#_spawnFfmpeg
   * @param {Array} args ffmpeg command line argument list
   * @param {Object} [options] spawn options (see above)
   * @param {Function} [processCB] callback called with process object and stdout/stderr ring buffers when process has been created
   * @param {Function} endCB callback called with error (if applicable) and stdout/stderr ring buffers when process finished
   * @private
   */
  proto._spawnFfmpeg = function(args: any[], options: any, processCB?: any, endCB?: any) {
    // Enable omitting options
    if (typeof options === 'function') {
      endCB = processCB;
      processCB = options;
      options = {};
    }

    // Enable omitting processCB
    if (typeof endCB === 'undefined') {
      endCB = processCB;
      processCB = function() {};
    }

    var done: (err: Error | null, ...rings: LinesRing[]) => void = endCB;
    var maxLines = 'stdoutLines' in options ? options.stdoutLines : this.options.stdoutLines;

    // Find ffmpeg
    this._getFfmpegPath(function(err, command) {
      if (err) {
        return done(err);
      } else if (!command || command.length === 0) {
        return done(new Error('Cannot find ffmpeg'));
      }

      // Apply niceness
      if (options.niceness && options.niceness !== 0 && !utils.isWindows) {
        args.unshift('-n', options.niceness, command);
        command = 'nice';
      }

      var stdoutRing = utils.linesRing(maxLines);
      var stdoutClosed = false;

      var stderrRing = utils.linesRing(maxLines);
      var stderrClosed = false;

      // Spawn process
      var ffmpegProc: ChildProcess = spawn(command, args, options);
      utils.processStarted(ffmpegProc);

      if (ffmpegProc.stderr) {
        ffmpegProc.stderr.setEncoding('utf8');
      }

      ffmpegProc.on('error', function(err: Error) {
        done(err);
      });

      // Ensure we wait for captured streams to end before calling endCB
      var exitError: Error | null = null;
      function handleExit(err?: Error) {
        if (err) {
          exitError = err;
        }

        if (processExited && (stdoutClosed || !options.captureStdout) && stderrClosed) {
          done(exitError, stdoutRing, stderrRing);
        }
      }

      // Handle process exit
      var processExited = false;
      ffmpegProc.on('exit', function(code, exitSignal) {
        var signal = utils.exitSignal(ffmpegProc, code, exitSignal);
        processExited = true;

        if (signal || code) {
          var error: FfmpegError = new Error(signal ? 'ffmpeg was killed with signal ' + signal : 'ffmpeg exited with code ' + code);
          error.exitCode = signal ? null : code;
          error.signal = signal;
          handleExit(error);
        } else {
          handleExit();
        }
      });

      // Capture stdout if specified
      if (options.captureStdout) {
        ffmpegProc.stdout!.on('data', function(data) {
          stdoutRing.append(data);
        });

        ffmpegProc.stdout!.on('close', function() {
          stdoutRing.close();
          stdoutClosed = true;
          handleExit();
        });
      }

      // Capture stderr if specified
      ffmpegProc.stderr!.on('data', function(data) {
        stderrRing.append(data);
      });

      ffmpegProc.stderr!.on('close', function() {
        stderrRing.close();
        stderrClosed = true;
        handleExit();
      });

      // Call process callback
      processCB(ffmpegProc, stdoutRing, stderrRing);
    });
  };


  /**
   * Build the argument list for an ffmpeg command
   *
   * @method FfmpegCommand#_getArguments
   * @param {String} [fpsMode] use -fps_mode with this value for all outputs, instead of -vsync
   * @return argument list
   * @private
   */
  proto._getArguments = function(fpsMode?: string) {
    // -vsync could be anywhere and applied to all outputs, -fps_mode must be set for each of them
    var clean = fpsMode ? withoutVsync : function(args: any[]) { return args; };
    var complexFilters = this._complexFilters.get();

    var fileOutput = this._outputs.some(function(output) {
      return output.isFile;
    });

    return ([] as any[]).concat(
        // Inputs and input options
        this._inputs.reduce(function(args: any[], input) {
          var source = input.temp?.path || (typeof input.source === 'string' ? input.source : 'pipe:0');

          // For each input, add input options, then '-i <source>'
          return args.concat(
            clean(input.options.get()),
            ['-i', source]
          );
        }, []),

        // Global options
        clean(this._global.get()),

        // Overwrite if we have file outputs
        fileOutput ? ['-y'] : [],

        // Complex filters
        complexFilters,

        // Outputs, filters and output options
        this._outputs.reduce(function(args: any[], output) {
          var sizeFilters = utils.makeFilterStrings(output.sizeFilters.get());
          var audioFilters = output.audioFilters.get();
          var videoFilters = output.videoFilters.get().concat(sizeFilters);
          var outputArg: string[];

          if (!output.target) {
            outputArg = [];
          } else if (typeof output.target === 'string') {
            outputArg = [output.target];
          } else {
            outputArg = ['pipe:1'];
          }

          return args.concat(
            output.audio.get(),
            audioFilters.length ? ['-filter:a', audioFilters.join(',')] : [],
            output.video.get(),
            videoFilters.length ? ['-filter:v', videoFilters.join(',')] : [],
            fpsMode ? ['-fps_mode', fpsMode] : [],
            clean(output.options.get()),
            typeof output.target === 'object' ? fragmentOptions(output) : [],
            outputArg
          );
        }, [])
      );
  };


  /**
   * Prepare execution of an ffmpeg command
   *
   * Checks prerequisites for the execution of the command (codec/format availability, flvtool...),
   * then builds the argument list for ffmpeg and pass them to 'callback'.
   *
   * @method FfmpegCommand#_prepare
   * @param {Function} callback callback with signature (err, args)
   * @param {Boolean} [readMetadata=false] read metadata before processing
   * @private
   */
  proto._prepare = function(callback, readMetadata) {
    var self = this;

    flow.waterfall([
      // Check codecs and formats
      function(cb: DoneCallback) {
        self._checkCapabilities(cb);
      },

      // Read metadata if required
      function(cb) {
        if (!readMetadata) {
          return cb();
        }

        self.ffprobe(0, function(err, data) {
          if (!err) {
            self._ffprobeData = data;
          }

          cb();
        });
      },

      // Check for flvtool2/flvmeta if necessary
      function(cb) {
        var flvmeta = self._outputs.some(function(output) {
          // Remove flvmeta flag on non-file output
          if (output.flags.flvmeta && !output.isFile) {
            self.logger.warn('Updating flv metadata is only supported for files');
            output.flags.flvmeta = false;
          }

          return output.flags.flvmeta;
        });

        if (flvmeta) {
          self._getFlvtoolPath(function(err, flvtool) {
            cb(err || (flvtool ? null : new Error('Cannot find flvmeta or flvtool2')));
          });
        } else {
          cb();
        }
      },

      // Build argument list
      function(cb) {
        var args;
        try {
          args = self._getArguments();
        } catch(e) {
          return cb(e);
        }

        cb(null, args);
      },

      // Replace -vsync if ffmpeg does not know it any more
      function(args, cb) {
        var index = args.lastIndexOf('-vsync');
        if (index === -1) {
          return cb(null, args);
        }

        self._hasVsync(function(err, known) {
          if (err || known) {
            return cb(err, args);
          }

          var value = String(args[index + 1]);
          cb(null, self._getArguments(fpsModes[value] || value));
        });
      },

      // Add "-strict experimental" option where needed
      function(args, cb) {
        self.availableEncoders(function(err, encoders) {
          for (var i = 0; i < args.length; i++) {
            if (args[i] === '-acodec' || args[i] === '-vcodec') {
              i++;

              if ((args[i] in encoders) && encoders[args[i]].experimental) {
                args.splice(i + 1, 0, '-strict', 'experimental');
                i += 2;
              }
            }
          }

          cb(null, args);
        });
      }
    ], callback as (err: Error | null, args?: string[]) => void);

    if (!readMetadata) {
      // Read metadata as soon as 'progress' listeners are added

      if (this.listeners('progress').length > 0) {
        // Read metadata in parallel
        runFfprobe(this);
      } else {
        // Read metadata as soon as the first 'progress' listener is added
        this.once('newListener', function(this: Command, event) {
          if (event === 'progress') {
            runFfprobe(this);
          }
        });
      }
    }
  };


  /**
   * Run ffmpeg command
   *
   * Without options, this returns the command: use the 'end' and 'error' events to know when it finishes.
   *
   * With an options object, even an empty one, this returns a promise.  Events are still emitted, but an
   * 'error' listener is not needed.  Once the promise is settled ffmpeg has stopped, and output streams have
   * written everything.
   *
   * @method FfmpegCommand#run
   * @category Processing
   * @aliases exec,execute
   *
   * @param {Object} [options] promise options
   * @param {String|Writable} [options.to] output file path or stream, added to the outputs that are already set
   * @param {AbortSignal} [options.signal] stops ffmpeg when aborted, and rejects with the reason of the signal
   * @return {FfmpegCommand|Promise} the command, or a promise for ffmpeg's { stdout, stderr }
   */
  proto.exec =
  proto.execute =
  proto.run = function(this: Command, options?: Ffmpeg.RunOptions) {
    // Other arguments have always been ignored, such as a callback or an event
    if (!options || Object.getPrototypeOf(options) !== Object.prototype) {
      start(this);
      return this;
    }

    var self = this;
    var signal = options.signal;
    var cancel: () => void;

    return new Promise<Ffmpeg.RunResult>(function(resolve, reject) {
      if ('to' in options) {
        self.output(options.to!);
      }

      signal?.throwIfAborted();

      cancel = start(self, function(err, result) {
        if (err) {
          reject(err);
        } else {
          resolve(result);
        }
      }, signal);
      signal?.addEventListener('abort', cancel);
    }).finally(function() {
      signal?.removeEventListener('abort', cancel);
    });
  } as Command['run'];


  /**
   * Run ffmpeg and get the output as a Buffer
   *
   * ffmpeg writes to a temporary file, so this also works for formats that can't be written to a stream.
   *
   * @method FfmpegCommand#toBuffer
   * @category Processing
   *
   * @param {Object} [options] promise options
   * @param {AbortSignal} [options.signal] stops ffmpeg when aborted, and rejects with the reason of the signal
   * @return {Promise<Buffer>}
   */
  proto.toBuffer = async function(this: Command, options?: Ffmpeg.ToBufferOptions) {
    if ('target' in this._currentOutput || !this._currentOutput.options.find('-f')) {
      throw new Error('No output format specified, set one with format() before toBuffer()');
    }

    var dir = await tempFiles.createDir();

    try {
      var file = path.join(dir, 'output');
      this.output(file);
      await this.run({ signal: options?.signal });
      return await fs.promises.readFile(file);
    } finally {
      tempFiles.removeDir(dir);
    }
  };


  /**
   * Start a command
   *
   * @param {FfmpegCommand} self
   * @param {Function} [settle] called with (err, result) when everything has stopped; without it, errors are only emitted
   * @param {AbortSignal} [signal] gives the reason when cancelling
   * @return {Function} function that cancels the command
   * @private
   */
  function start(self: Command, settle?: Callback<Ffmpeg.RunResult>, signal?: AbortSignal) {

    // Check if at least one output is present
    var outputPresent = self._outputs.some(function(output) {
      return 'target' in output;
    });

    if (!outputPresent) {
      throw new Error('No output specified');
    }

    // Get output stream if any
    var streamOutput = self._outputs.filter(function(output) {
      return typeof output.target !== 'string';
    })[0];
    var outputStream = streamOutput && streamOutput.target as Writable;

    // Get input stream if any
    var streamInput = self._inputs.filter(function(input) {
      return input.isStream;
    })[0];
    var inputStream = streamInput && streamInput.source as Readable;

    // Data from memory is in temporary files until ffmpeg has stopped
    var tempInputs = self._inputs.filter(function(input) {
      return input.temp || utils.isData(input.source);
    });
    var tempReady = Promise.all(tempInputs.map(tempFiles.acquire));

    function releaseTempInputs() {
      tempInputs.splice(0).forEach(tempFiles.release);
    }

    // The process, until it has stopped
    var running: ChildProcess | undefined;
    var stopped: ChildProcess | undefined;
    var error: Error | null = null;
    var result: Ffmpeg.RunResult = { stdout: '', stderr: '' };

    // Settle the promise if there is one, once nothing uses the files and streams any more
    function settleWhenDone() {
      if (!settle || running) {
        return;
      }

      if (error || !outputStream) {
        return settle(error, result);
      }

      function streamDone(err?: Error | null) {
        settle!(err ? outputStreamError(err) : null, result);
      }

      // pipe() never ends these streams, so only wait until everything has been passed on
      var staysOpen = streamOutput.pipeopts!.end === false ||
        outputStream === process.stdout || outputStream === process.stderr;

      if (staysOpen) {
        finished(stopped!.stdout!, streamDone);
      } else {
        finished(outputStream, { readable: false }, streamDone);
      }
    }

    // Ensure we send 'end' or 'error' only once
    var ended = false;
    function emitEnd(err: Error | null, stdout?: string, stderr?: string) {
      if (!ended) {
        ended = true;

        if (err) {
          if (stderr !== undefined) {
            (err as FfmpegError).stderr = stderr;
          }

          error = err;
        } else {
          result = { stdout: stdout!, stderr: stderr! };
        }

        if (!running) {
          releaseTempInputs();
        }

        settleWhenDone();

        if (!err) {
          self.emit('end', stdout, stderr);
        } else if (!settle || self.listenerCount('error')) {
          // Without listeners this throws, which is only useful when there is no promise
          self.emit('error', err, stdout, stderr);
        }
      }
    }

    // Promises wait for the process, so make sure that it stops: ffmpeg can ignore SIGTERM while it waits for input
    function stop(ffmpegProc: ChildProcess, killSignal?: NodeJS.Signals) {
      utils.killProcess(ffmpegProc, settle ? 'SIGKILL' : killSignal);
    }

    // Without data from memory, this is not later than it has always been
    if (tempInputs.length) {
      tempReady.then(function() {
        if (!ended) {
          self._prepare(runFfmpeg);
        }
      }, emitEnd);
    } else {
      self._prepare(runFfmpeg);
    }

    function runFfmpeg(err: Error | null, args: string[]) {
      if (ended) {
        // Cancelled before ffmpeg was started
        return;
      }

      if (err) {
        return emitEnd(err);
      }

      // Run ffmpeg
      self._spawnFfmpeg(
        args,
        {
          captureStdout: !outputStream,
          niceness: self.options.niceness,
          cwd: self.options.cwd,
          windowsHide: true
        }, 

        function processCB(ffmpegProc, stdoutRing, stderrRing) {
          self.ffmpegProc = running = ffmpegProc;
          self.emit('start', 'ffmpeg ' + args.join(' '));

          // Pipe input stream if any
          if (inputStream) {
            inputStream.on('error', function(err) {
              var reportingErr: StreamError = new Error('Input stream error: ' + err.message);
              reportingErr.inputStreamError = err;
              emitEnd(reportingErr);
              stop(ffmpegProc);
            });

            // Set stdin error handler on ffmpeg (prevents nodejs catching the error, but
            // ffmpeg will fail anyway, so no need to actually handle anything)
            ffmpegProc.stdin!.on('error', function() {});

            mp4Stream.pipe(inputStream, ffmpegProc.stdin!, function(err) {
              emitEnd(err);
              stop(ffmpegProc);
            });
          }

          // Setup timeout if requested
          if (self.options.timeout) {
            self.processTimer = setTimeout(function() {
              var msg = 'process ran into a timeout (' + self.options.timeout + 's)';

              emitEnd(new Error(msg), stdoutRing.get(), stderrRing.get());
              stop(ffmpegProc);
            }, self.options.timeout * 1000);
          }


          if (outputStream) {
            // Pipe ffmpeg stdout to output stream
            ffmpegProc.stdout!.pipe(outputStream, streamOutput.pipeopts);

            // Handle output stream events
            outputStream.on('close', function() {
              self.logger.debug('Output stream closed, scheduling kill for ffmpeg process');

              // Don't kill process yet, to give a chance to ffmpeg to
              // terminate successfully first  This is necessary because
              // under load, the process 'exit' event sometimes happens
              // after the output stream 'close' event.
              setTimeout(function() {
                emitEnd(new Error('Output stream closed'));
                stop(ffmpegProc);
              }, 20);
            });

            outputStream.on('error', function(err) {
              self.logger.debug('Output stream error, killing ffmpeg process');
              emitEnd(outputStreamError(err), stdoutRing.get(), stderrRing.get());
              utils.killProcess(ffmpegProc, 'SIGKILL');
            });
          }

          // Setup stderr handling
          if (stderrRing) {

            // 'stderr' event
            if (self.listeners('stderr').length) {
              stderrRing.callback(function(line) {
                self.emit('stderr', line);
              });
            }

            // 'codecData' event
            if (self.listeners('codecData').length) {
              var codecDataSent = false;
              var codecObject = {};

              stderrRing.callback(function(line) {
                if (!codecDataSent)
                  codecDataSent = utils.extractCodecData(self, line, codecObject);
              });
            }

            // 'progress' event
            if (self.listeners('progress').length) {
              stderrRing.callback(function(line) {
                utils.extractProgress(self, line);
              });
            }
          }
        },

        function endCB(err, stdoutRing: LinesRing | undefined, stderrRing: LinesRing | undefined) {
          clearTimeout(self.processTimer);
          delete self.ffmpegProc;
          stopped = running;
          running = undefined;
          releaseTempInputs();

          if (ended) {
            // The error was already sent, but the promise was waiting for the process
            return settleWhenDone();
          }

          if (!stdoutRing || !stderrRing) {
            // ffmpeg could not be started
            return emitEnd(err);
          }

          var stdout = stdoutRing.get();
          var stderr = stderrRing.get();

          if (err) {
            if (err.message.match(/ffmpeg exited with code/)) {
              // Add ffmpeg error message
              err.message += ': ' + utils.extractError(stderr) + utils.extractDetails(stderr);
            }

            emitEnd(err, stdout, stderr);
          } else {
            // Find out which outputs need flv metadata
            var flvmeta = self._outputs.filter(function(output) {
              return output.flags.flvmeta;
            });

            if (flvmeta.length) {
              self._getFlvtoolPath(function(err, flvtool) {
                if (err) {
                  return emitEnd(err);
                }

                flow.each(
                  flvmeta,
                  function(output, cb) {
                    spawn(flvtool, ['-U', output.target as string], {windowsHide: true})
                      .on('error', function(err) {
                        cb(new Error('Error running ' + flvtool + ' on ' + output.target + ': ' + err.message));
                      })
                      .on('exit', function(code, signal) {
                        if (code !== 0 || signal) {
                          cb(
                            new Error(flvtool + ' ' +
                              (signal ? 'received signal ' + signal
                                      : 'exited with code ' + code) +
                              ' when running on ' + output.target)
                          );
                        } else {
                          cb();
                        }
                      });
                  },
                  function(err) {
                    if (err) {
                      emitEnd(err);
                    } else {
                      emitEnd(null, stdout, stderr);
                    }
                  }
                );
              });
            } else {
              emitEnd(null, stdout, stderr);
            }
          }
        }
      );
    }

    return function cancel() {
      // The reason can be anything, even null
      var reason = signal!.reason || new DOMException('This operation was aborted', 'AbortError');
      if (!ended) {
        emitEnd(reason);

        if (running) {
          stop(running);
        }
      } else if (!running) {
        // Only an output stream is still busy
        settle!(reason, result);
      }
    };
  }


  /**
   * Renice current and/or future ffmpeg processes
   *
   * Ignored on Windows platforms.
   *
   * @method FfmpegCommand#renice
   * @category Processing
   *
   * @param {Number} [niceness=0] niceness value between -20 (highest priority) and 20 (lowest priority)
   * @return FfmpegCommand
   */
  proto.renice = function(niceness) {
    if (!utils.isWindows) {
      niceness = niceness || 0;

      if (niceness < -20 || niceness > 20) {
        this.logger.warn('Invalid niceness value: ' + niceness + ', must be between -20 and 20');
      }

      niceness = Math.min(20, Math.max(-20, niceness));
      this.options.niceness = niceness;

      if (this.ffmpegProc) {
        var logger = this.logger;
        var pid = this.ffmpegProc.pid;
        var renice = spawn('renice', [String(niceness), '-p', String(pid)], {windowsHide: true});

        renice.on('error', function(err) {
          logger.warn('could not renice process ' + pid + ': ' + err.message);
        });

        renice.on('exit', function(code, signal) {
          if (signal) {
            logger.warn('could not renice process ' + pid + ': renice was killed by signal ' + signal);
          } else if (code) {
            logger.warn('could not renice process ' + pid + ': renice exited with ' + code);
          } else {
            logger.info('successfully reniced process ' + pid + ' to ' + niceness + ' niceness');
          }
        });
      }
    }

    return this;
  };


  /**
   * Kill current ffmpeg process, if any
   *
   * @method FfmpegCommand#kill
   * @category Processing
   *
   * @param {String} [signal=SIGKILL] signal name
   * @return FfmpegCommand
   */
  proto.kill = function(signal) {
    if (!this.ffmpegProc) {
      this.logger.warn('No running ffmpeg process, cannot send signal');
    } else {
      utils.killProcess(this.ffmpegProc, (signal || 'SIGKILL') as NodeJS.Signals);
    }

    return this;
  };
};
