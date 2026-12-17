// BetterBet's public copy does not record market data. The engine's calls to the recorder land here and do nothing.
export const createRecorder = () => ({
  boot() {}, book() {}, trade() {}, clock() {}, tick() {}, setExported() {},
  status: () => ({ status: 'off', reason: 'off', since: 0, exportedThrough: null }),
});
export const recSlugs = () => [];
export const pruneRecording = async () => null;
