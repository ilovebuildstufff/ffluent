/*jshint node:true*/
/*global describe,it*/
'use strict';

var assert = require('assert');
var parsers = require('../lib/capability-parsers');

// The lists below follow the printf layouts in ffmpeg's own source code:
// cmdutils.c up to 4.4, fftools/opt_common.c from 5.0.

var filterLegend = [
  '  A = Audio input/output',
  '  V = Video input/output',
  '  N = Dynamic number and/or type of input/output',
  '  | = Source or sink filter'
];

var filterRows = [
  ['T.', 'acrossfade', 'AA->A', 'Cross fade two input audio streams.'],
  ['..', 'amix', 'N->A', 'Audio mixing.'],
  ['..', 'anull', 'A->A', 'Pass the source unchanged to the output.'],
  ['..', 'avsynctest', '|->AV', 'Generate an Audio Video Sync Test.'],
  ['..', 'color', '|->V', 'Provide an uniformly colored input.'],
  ['..', 'concat', 'N->N', 'Concatenate audio and video streams.'],
  ['TS', 'maskedmerge', 'VVV->V', 'Merge first stream with second stream using third stream as mask.'],
  ['..', 'nullsink', 'V->|', 'Do absolutely nothing with the input video.'],
  ['..', 'showwaves', 'A->V', 'Convert input audio to a video output.'],
  ['..', 'split', 'V->N', 'Pass on the input to N video outputs.']
];

function filterList(flagLegend, flags, nameWidth) {
  return ['Filters:'].concat(flagLegend, filterLegend, filterRows.map(function(row) {
    return flags(row[0]) + row[1].padEnd(nameWidth) + ' ' + row[2].padEnd(10) + ' ' + row[3];
  }), '');
}

var filterLayouts = {
  'without flags (before 2.0)': filterList([], function() { return ''; }, 16),
  'with three flags (2.8 to 7.1)': filterList(
    ['  T.. = Timeline support', '  .S. = Slice threading', '  ..C = Command support'],
    function(flags) { return ' ' + flags + 'C '; }, 17),
  'with two flags (2.0 and 8.0)': filterList(
    ['  T.. = Timeline support', '  .S. = Slice threading'],
    function(flags) { return ' ' + flags + ' '; }, 17),
  'with two flags and a separator line (9.1)': filterList(
    ['  T.. = Timeline support', '  .S. = Slice threading', '  ------'],
    function(flags) { return ' ' + flags + ' '; }, 17)
};

var formatLayouts = {
  'with two columns (up to 6.1)': [
    'File formats:',
    ' D. = Demuxing supported',
    ' .E = Muxing supported',
    ' --',
    ' D  dshow           DirectShow capture',
    '  E dvd             MPEG-2 PS (DVD VOB)',
    ' DE fbdev           Linux framebuffer',
    ' D  lavfi           Libavfilter virtual input device',
    '  E mp4             MP4 (MPEG-4 Part 14)',
    ' D  mov,mp4,m4a,3gp,3g2,mj2 QuickTime / MOV',
    '  E sdl,sdl2        SDL2 output device',
    ' DE wav             WAV / WAVE (Waveform Audio)',
    ''
  ],
  'with a device column (7.0 and later)': [
    'Formats:',
    ' D.. = Demuxing supported',
    ' .E. = Muxing supported',
    ' ..d = Is a device',
    ' ---',
    ' D d dshow           DirectShow capture',
    '  E  dvd             MPEG-2 PS (DVD VOB)',
    ' DEd fbdev           Linux framebuffer',
    ' D d lavfi           Libavfilter virtual input device',
    '  E  mp4             MP4 (MPEG-4 Part 14)',
    ' D   mov,mp4,m4a,3gp,3g2,mj2 QuickTime / MOV',
    '  Ed sdl,sdl2        SDL2 output device',
    ' DE  wav             WAV / WAVE (Waveform Audio)',
    ''
  ]
};

var lineBreaks = { 'Unix': '\n', 'Windows': '\r\n' };

function eachLayout(layouts, check) {
  Object.keys(layouts).forEach(function(layout) {
    Object.keys(lineBreaks).forEach(function(system) {
      it('should read lists ' + layout + ', ' + system + ' line breaks', function() {
        check(layouts[layout].join(lineBreaks[system]));
      });
    });
  });
}

describe('Capability parsers', function() {
  describe('parseFilters', function() {
    eachLayout(filterLayouts, function(stdout) {
      var filters = parsers.parseFilters(stdout);

      function check(name, input, multipleInputs, output, multipleOutputs) {
        assert.deepStrictEqual(filters[name], {
          description: filterRows.filter(function(row) { return row[1] === name; })[0][3],
          input: input,
          multipleInputs: multipleInputs,
          output: output,
          multipleOutputs: multipleOutputs
        }, name);
      }

      assert.deepStrictEqual(Object.keys(filters), filterRows.map(function(row) { return row[1]; }));

      check('anull', 'audio', false, 'audio', false);
      check('acrossfade', 'audio', true, 'audio', false);
      check('maskedmerge', 'video', true, 'video', false);
      check('color', 'none', false, 'video', false);
      check('nullsink', 'video', false, 'none', false);
      check('showwaves', 'audio', false, 'video', false);
      check('amix', 'dynamic', true, 'audio', false);
      check('split', 'video', false, 'dynamic', true);
      check('concat', 'dynamic', true, 'dynamic', true);
      check('avsynctest', 'none', false, 'mixed', true);
    });
  });

  describe('parseFormats', function() {
    eachLayout(formatLayouts, function(stdout) {
      var formats = parsers.parseFormats(stdout);

      function check(name, canDemux, canMux, description) {
        assert.deepStrictEqual(formats[name],
          { description: description, canDemux: canDemux, canMux: canMux }, name);
      }

      assert.deepStrictEqual(Object.keys(formats).sort(), [
        '3g2', '3gp', 'dshow', 'dvd', 'fbdev', 'lavfi', 'm4a', 'mj2', 'mov', 'mp4', 'sdl', 'sdl2', 'wav'
      ]);

      check('lavfi', true, false, 'Libavfilter virtual input device');
      check('dshow', true, false, 'DirectShow capture');
      check('sdl2', false, true, 'SDL2 output device');
      check('fbdev', true, true, 'Linux framebuffer');
      check('mp4', true, true, 'MP4 (MPEG-4 Part 14)');
      check('mov', true, false, 'QuickTime / MOV');
      check('wav', true, true, 'WAV / WAVE (Waveform Audio)');
      check('dvd', false, true, 'MPEG-2 PS (DVD VOB)');
    });
  });
});
