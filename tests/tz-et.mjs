// Import first in every test file: the extension shows times in the computer's zone (ui/format.js), and the tests'
// expected clocks and trading days are written in US Eastern, so they pin it to make results the same on any machine.
process.env.TZ = 'America/New_York';
