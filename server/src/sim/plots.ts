/**
 * Plot Build: the game's one mode (the user, 2026-12-16). A room holds PLOT_COUNT players; its world is
 * a flat ground (worldgen GEN_PLOTS) with the lobby street along the middle (z in [-16, 16)) and a row
 * of four PLOT_SIZE x PLOT_SIZE plots on each side of it. Each player in the room gets a plot of their
 * own: only they build, break or use things on it; the lobby, the streets and other plots are not
 * theirs to touch (they walk and fly everywhere and look).
 *
 * A plot is whole chunks (PLOT_CHUNKS x PLOT_CHUNKS) and every plot's ground is generated the same
 * (plain grass), so a build moves between plots as its chunks' packed edits (they are relative to their
 * chunk already): the build is kept in the player's account when they leave and comes back on whatever
 * plot they get next time, in any room. The borders, the street and the signs with the owners' names
 * are in the chunks between plots, never in a plot's own chunks.
 *
 * Shared by the server (rooms/WorldRoom.ts, sim/session.ts, sim/worldgen.ts) and the browser (who owns
 * what, the way home): no imports beyond constants.
 */
import { CHUNK } from './constants.ts'

/** players (and plots) per room */
export const PLOT_COUNT = 8
/** a plot's side in chunks, and in blocks */
export const PLOT_CHUNKS = 4
export const PLOT_SIZE = PLOT_CHUNKS * CHUNK
/** y of the ground's top block (grass on a plot); players stand at GROUND_Y + 1 */
export const PLOT_GROUND_Y = 32
/** the lobby street: z in [-LOBBY_HALF, LOBBY_HALF), the whole length of the rows */
export const LOBBY_HALF = 16
/** the plots' columns: their west edge (chunk x), west to east; a cross street (x in [-16, 16)) in the middle */
const COLUMN_CX = [-10, -5, 1, 6] as const
/** the two rows' north edge (chunk z): north of the lobby, then south of it */
const ROW_CZ = [-5, 1] as const
/** the whole layout (the rows, their borders and the lobby) lies within this square round (0, 0) */
export const LAYOUT_HALF = 176

/** where plot i starts (its north-west corner block) */
export const plotOrigin = (i: number): [number, number] => [COLUMN_CX[i % 4] * CHUNK, ROW_CZ[i < 4 ? 0 : 1] * CHUNK]

/** the row of plot i: 0 north of the lobby, 1 south of it */
export const plotRow = (i: number) => (i < 4 ? 0 : 1)

/** the plot (0 .. PLOT_COUNT - 1) block column (x, z) is on, or -1 (lobby, streets, borders, the land round) */
export const plotAt = (x: number, z: number): number => {
  const cx = Math.floor(x / CHUNK)
  const cz = Math.floor(z / CHUNK)
  let row = -1
  for (let r = 0; r < 2; r++) if (cz >= ROW_CZ[r] && cz < ROW_CZ[r] + PLOT_CHUNKS) row = r
  if (row < 0) return -1
  for (let c = 0; c < 4; c++) if (cx >= COLUMN_CX[c] && cx < COLUMN_CX[c] + PLOT_CHUNKS) return row * 4 + c
  return -1
}

/** the chunks of plot i (chunk x, z), PLOT_CHUNKS x PLOT_CHUNKS of them */
export const plotChunks = (i: number): [number, number][] => {
  const [x0, z0] = plotOrigin(i)
  const out: [number, number][] = []
  for (let dz = 0; dz < PLOT_CHUNKS; dz++) for (let dx = 0; dx < PLOT_CHUNKS; dx++) out.push([x0 / CHUNK + dx, z0 / CHUNK + dz])
  return out
}

/** the sign with the owner's name in front of plot i (in the lobby, facing it: sign_0 + facing) */
export const plotSign = (i: number): { x: number; y: number; z: number; facing: number } => {
  const [x0, z0] = plotOrigin(i)
  return plotRow(i) === 0 ? { x: x0 + PLOT_SIZE / 2, y: PLOT_GROUND_Y + 1, z: z0 + PLOT_SIZE + 1, facing: 0 } : { x: x0 + PLOT_SIZE / 2, y: PLOT_GROUND_Y + 1, z: z0 - 2, facing: 2 }
}

/** where a player is put on their own plot (feet): just inside its front edge, in the middle */
export const plotHome = (i: number): { x: number; y: number; z: number } => {
  const [x0, z0] = plotOrigin(i)
  return { x: x0 + PLOT_SIZE / 2 + 0.5, y: PLOT_GROUND_Y + 1, z: plotRow(i) === 0 ? z0 + PLOT_SIZE - 2.5 : z0 + 2.5 }
}

/** where everyone comes in: the middle of the lobby (feet) */
export const LOBBY_SPAWN = { x: 0.5, y: PLOT_GROUND_Y + 1, z: 0.5 }

/** a key ("x,y,z") moved from plot `from` to plot `to` (null when it is not on `from`) */
export const movePlotKey = (key: string, from: number, to: number): string | null => {
  const p = key.split(',').map(Number)
  if (p.length !== 3 || p.some(n => !Number.isInteger(n))) return null
  const [fx, fz] = plotOrigin(from)
  if (plotAt(p[0], p[2]) !== from) return null
  const [tx, tz] = plotOrigin(to)
  return `${p[0] - fx + tx},${p[1]},${p[2] - fz + tz}`
}

/** a key on plot i made relative to its corner ("dx,y,dz"), or null when it is not on plot i */
export const toPlotKey = (key: string, i: number): string | null => {
  const p = key.split(',').map(Number)
  if (p.length !== 3 || p.some(n => !Number.isInteger(n)) || plotAt(p[0], p[2]) !== i) return null
  const [x0, z0] = plotOrigin(i)
  return `${p[0] - x0},${p[1]},${p[2] - z0}`
}

/** a relative key ("dx,y,dz") placed on plot i, or null when it does not fit inside a plot */
export const fromPlotKey = (rel: string, i: number): string | null => {
  const p = rel.split(',').map(Number)
  if (p.length !== 3 || p.some(n => !Number.isInteger(n))) return null
  if (p[0] < 0 || p[0] >= PLOT_SIZE || p[2] < 0 || p[2] >= PLOT_SIZE) return null
  const [x0, z0] = plotOrigin(i)
  return `${p[0] + x0},${p[1]},${p[2] + z0}`
}

/** who owns which plot in a room: a session id per plot ('' = free) */
export class Plots {
  owners: string[] = new Array(PLOT_COUNT).fill('')

  /** the plot of this session, or -1 */
  of(sessionId: string) {
    return this.owners.indexOf(sessionId)
  }

  /** a free plot for this session (on `row` when one is free there: a build keeps the side it faces), or -1 */
  take(sessionId: string, row?: number): number {
    const had = this.of(sessionId)
    if (had >= 0) return had
    let pick = -1
    for (let i = 0; i < PLOT_COUNT && pick < 0; i++) if (!this.owners[i] && (row === undefined || plotRow(i) === row)) pick = i
    for (let i = 0; i < PLOT_COUNT && pick < 0; i++) if (!this.owners[i]) pick = i
    if (pick >= 0) this.owners[pick] = sessionId
    return pick
  }

  /** the session's plot is free again (its old index, or -1) */
  free(sessionId: string): number {
    const i = this.of(sessionId)
    if (i >= 0) this.owners[i] = ''
    return i
  }

  /** may this session build, break or use things at block column (x, z)? Only on their own plot */
  mayEdit(sessionId: string, x: number, z: number) {
    const i = plotAt(x, z)
    return i >= 0 && this.owners[i] === sessionId
  }
}
