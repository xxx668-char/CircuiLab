const round = n => Number(n.toFixed(3));

function findPads(board, address) {
  const [ref, num] = address.split('.');
  return board.pads.filter(p => p.ref === ref && String(p.num) === num);
}
function distance(board, from, to) {
  const a = findPads(board, from), b = findPads(board, to);
  return a.length && b.length ? round(Math.min(...a.flatMap(p => b.map(q => Math.hypot(p.x - q.x, p.y - q.y))))) : null;
}
export function boardMetrics(fixture, design, board) {
  const trackLengthMm = round(board.tracks.reduce((sum, p) => sum + Math.hypot(p.x2 - p.x1, p.y2 - p.y1), 0));
  const rails = Object.fromEntries(fixture.powerNets.map(net => {
    const lines = board.tracks.filter(track => track.net === net);
    return [net, lines.length ? round(Math.min(...lines.map(p => p.width))) : null];
  }));
  const pinMismatches = design.parts.flatMap(part => Object.entries(part.pins).flatMap(([num, net]) => {
    const key = part.ref + '.' + num;
    const pads = findPads(board, key);
    return net && (!pads.length || pads.some(p => p.net !== net)) ? [{pin: key, expected: net}] : [];
  }));
  return {
    trackLengthMm, vias: board.vias.length, powerWidthsMm: rails, pinMismatches,
    decouplingMm: Object.fromEntries(fixture.distances.filter(check => check.caps)
      .map(({pin, caps}) => {
        const distances = caps.map(cap => distance(board, pin, cap)).filter(Number.isFinite);
        return [pin, distances.length ? Math.min(...distances) : null];
      })),
    connectorPullDownMm: Object.fromEntries(fixture.distances.filter(check => check.target)
      .map(({pin, target}) => [pin + '–' + target, distance(board, pin, target)])),
  };
}
