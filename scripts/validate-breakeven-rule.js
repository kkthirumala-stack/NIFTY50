// Second engine for the breakeven rule, written from the rule's text and sharing
// no code with research_real_prices.py. real-prices.test.js compares the two.
const fs = require('fs'),
  z = require('zlib'),
  path = require('path')
const L = z
  .gunzipSync(fs.readFileSync(path.join(__dirname, '../history/nifty-option-history.csv.gz')))
  .toString()
  .trim()
  .split('\n')
const H = L[0].trim().split(','),
  ix = (n) => H.indexOf(n)
const T = (s) => Date.parse(s + 'T00:00:00Z') / 864e5
const Q = new Map(),
  S = new Map(),
  E = new Map()
for (const l of L.slice(1)) {
  const c = l.trim().split(',')
  const d = T(c[ix('date')]),
    e = T(c[ix('expiry')])
  S.set(d, +c[ix('spot')])
  if (e - d > 70 || c[ix('option_type')] !== 'CE') {
    if (c[ix('option_type')] === 'PE' && e - d <= 70) {
      ;(E.get(e) || E.set(e, new Set()).get(e)).add(d)
    }
    continue
  }
  ;(E.get(e) || E.set(e, new Set()).get(e)).add(d)
  const k = d + '|' + e
  ;(Q.get(k) || Q.set(k, new Map()).get(k)).set(+c[ix('strike')], +c[ix('close')])
}
const D = [...S.keys()].sort((a, b) => a - b)
const erf = (x) => {
  const t = 1 / (1 + 0.5 * Math.abs(x))
  const r =
    t *
    Math.exp(
      -x * x -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
    )
  return x >= 0 ? 1 - r : r - 1
}
const N = (x) => 0.5 * (1 + erf(x / Math.SQRT2))
const bs = (s, k, t, v) => {
  const q = v * Math.sqrt(t),
    d = (Math.log(s / k) + (0.065 + (v * v) / 2) * t) / q
  return s * N(d) - k * Math.exp(-0.065 * t) * N(d - q)
}
const iv = (s, k, t, p) => {
  let a = 0.01,
    b = 3
  if (p <= bs(s, k, t, a) + 0.05 || p >= bs(s, k, t, b)) return null
  for (let i = 0; i < 60; i++) {
    const m = (a + b) / 2
    bs(s, k, t, m) > p ? (b = m) : (a = m)
  }
  return (a + b) / 2
}
function px(d, e, k) {
  const s = S.get(d)
  if (d >= e) return Math.max(0, s - k)
  const c = Q.get(d + '|' + e)
  if (!c) return null
  if (c.has(k)) return c.get(k)
  const ks = [...c.keys()].sort((a, b) => a - b),
    t = (e - d) / 365,
    lo = ks.filter((x) => x < k).slice(-3),
    hi = ks.filter((x) => x > k).slice(0, 3)
  const f = (a) => a.map((x) => [x, iv(s, x, t, c.get(x))]).filter((x) => x[1])
  const A = f(lo),
    B = f(hi)
  if (!A.length && !B.length) return null
  let v
  if (A.length && B.length) {
    const [a, x] = A[A.length - 1],
      [b, y] = B[0]
    v = x + ((y - x) * (k - a)) / (b - a)
  } else v = (A.length ? A[A.length - 1] : B[0])[1]
  return bs(s, k, t, v)
}
const fee = (o, d) =>
  o.reduce((t, [q, p]) => {
    const v = Math.abs(q) * p * 65,
      x = v * 0.0003553 + v / 1e6,
      st = d < T('2024-10-01') ? 0.000625 : d < T('2026-04-01') ? 0.001 : 0.0015
    return (
      t +
      20 +
      x +
      (20 + x) * 0.18 +
      Math.min(1, Math.max(0.05, p / 2)) * Math.abs(q) * 65 +
      v * (q < 0 ? st : 0.00003)
    )
  }, 0)
const mon = {}
for (const [e, s] of E)
  if (s.has(e)) {
    const x = new Date(e * 864e5),
      k = x.getUTCFullYear() * 12 + x.getUTCMonth()
    mon[k] = Math.max(mon[k] || 0, e)
  }
const M = Object.values(mon)
  .filter((e) => new Date(e * 864e5).getUTCDate() >= 22)
  .sort((a, b) => a - b)
const wk = new Map()
for (const d of D) {
  const w = Math.floor((d + 3) / 7)
  if (!wk.has(w)) wk.set(w, d)
}
// wing: also buy n-1 calls this far above the sold ones. late: buy back a day after the signal.
function run(a, b, n, { wing = 0, late = false } = {}) {
  let r = []
  for (const d of wk.values()) {
    const c = M.filter((e) => e - d >= 25 && e - d <= 66).sort(
      (x, y) => Math.abs(x - d - 45) - Math.abs(y - d - 45)
    )
    const e = c[0]
    if (!e || (e === M[M.length - 1] && e - d < 31)) continue
    if (!E.get(e).has(d)) continue
    const s = S.get(d),
      at = Math.floor(s / 50 + 0.5) * 50,
      k1 = at + a,
      k2 = at + b,
      p = px(d, e, k1),
      q = px(d, e, k2),
      k3 = k2 + wing,
      z0 = wing ? px(d, e, k3) : 0
    if (p == null || q == null || z0 == null) continue
    const cr = n * q - p - (wing ? (n - 1) * z0 : 0),
      be = k2 + (cr + b - a) / (n - 1),
      g = be / s - 1
    if (cr <= 0 || g < 0.035 || g > 0.05) continue
    let cost = fee([[1, p], [-n, q], ...(wing ? [[n - 1, z0]] : [])], d),
      pnl = null,
      held = n,
      bank = 0,
      adj = 0,
      due = false
    for (const x of D.filter((x) => x > d)) {
      const u = px(x, e, k1),
        w = px(x, e, k2),
        y = wing ? px(x, e, k3) : 0
      if (u == null || w == null || y == null) continue
      if (x >= e) {
        pnl =
          65 * (u - p - held * (w - q) + bank + (wing && held > 1 ? (n - 1) * (y - z0) : 0)) -
          cost -
          fee(
            [[-1, u], [held, w], ...(wing && held > 1 ? [[1 - n, y]] : [])].filter(
              (o) => o[1] && o[0]
            ),
            x
          )
        break
      }
      const hit = S.get(x) >= be
      if (!adj && (late ? due : hit)) {
        adj = 1
        bank = (n - 1) * (q - w + (wing ? y - z0 : 0))
        held = 1
        cost += fee([[n - 1, w], ...(wing ? [[1 - n, y]] : [])], x)
      }
      due = hit
    }
    if (pnl != null) r.push([e, pnl, adj])
  }
  return r
}
module.exports = { run }
