// Petite clochette très légère (synthétisée, aucun fichier) : jouée quand il ne reste qu'à cliquer sur « Publier ».
// Document « offscreen » : le son passe même si la page n'a pas encore été touchée par le membre.
let ctx = null;
function chime() {
  ctx ||= new AudioContext();
  const t = ctx.currentTime + 0.02;
  const out = ctx.createGain();
  out.gain.value = 0.09; // très discret
  out.connect(ctx.destination);
  // Deux petites notes de clochette (harmoniques légèrement désaccordées, décroissance rapide).
  for (const [f, at] of [[1568, 0], [2093, 0.11]]) {
    for (const [mult, vol] of [[1, 1], [2.76, 0.25], [5.4, 0.08]]) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f * mult;
      g.gain.setValueAtTime(0, t + at);
      g.gain.linearRampToValueAtTime(vol, t + at + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.9);
      o.connect(g); g.connect(out);
      o.start(t + at); o.stop(t + at + 1);
    }
  }
}
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "offscreen:chime") { try { chime(); } catch { /* pas de son possible */ } }
});
