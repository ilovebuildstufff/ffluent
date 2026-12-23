import type { Filters, Formats } from '../index';

/*
 *! Parsers for the lists printed by ffmpeg -filters and ffmpeg -formats
 */

var lineBreakRegexp = /\r\n|\r|\n/;

// ' DE wav   description', with a third column marking devices since ffmpeg 7.0
var formatRegexp = /^ ([D ])([E ])[d ]? +([^ ]+) +(.*)$/;

// ' TSC name   A->V   description'. Depending on the version there are no flags, two or three.
// Each side of the arrow has one letter per stream, 'N' if that varies, or '|' if there is none.
var filterRegexp = /^(?: [T.][S.][C.]? )?([^ ]+) +([^ ]+)->([^ ]+) +(.*)$/;

var streamTypes: Record<string, string> = { A: 'audio', V: 'video', N: 'dynamic', '|': 'none' };

function streamType(streams: string) {
  var isMixed = streams.split('').some(function(letter) { return letter !== streams[0]; });
  return isMixed ? 'mixed' : streamTypes[streams[0]];
}

function hasMultiple(streams: string) {
  return streams === 'N' || streams.length > 1;
}

export = {
  parseFilters: function(stdout: string) {
    var lines = stdout.split(lineBreakRegexp);
    var data: Filters = {};

    lines.forEach(function(line) {
      var match = line.match(filterRegexp);
      if (match) {
        data[match[1]] = {
          description: match[4],
          input: streamType(match[2]),
          multipleInputs: hasMultiple(match[2]),
          output: streamType(match[3]),
          multipleOutputs: hasMultiple(match[3])
        };
      }
    });

    return data;
  },

  parseFormats: function(stdout: string) {
    var lines = stdout.split(lineBreakRegexp);
    var data: Formats = {};

    lines.forEach(function(line) {
      const match = line.match(formatRegexp);
      if (match) {
        match[3].split(',').forEach(function(format) {
          if (!(format in data)) {
            data[format] = {
              description: match[4],
              canDemux: false,
              canMux: false
            };
          }

          if (match[1] === 'D') {
            data[format].canDemux = true;
          }
          if (match[2] === 'E') {
            data[format].canMux = true;
          }
        });
      }
    });

    return data;
  }
};
