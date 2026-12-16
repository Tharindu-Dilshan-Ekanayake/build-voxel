/**
 * Plot Build: the "My Plot" button (top left, in play): the player's plot number, and a tap / click takes
 * them onto it (the same as the Home key, H). Plain DOM, changed only when the plot or visibility changes:
 * nothing per frame.
 */
export default class PlotButton {
  constructor(onHome: () => void) {
    this.el.type = 'button'
    this.el.className = 'plot-home hidden'
    this.el.title = 'Go to your plot'
    // (a tap here is not a look or a tap on the world under it)
    this.el.addEventListener('pointerdown', e => e.stopPropagation())
    this.el.addEventListener('touchstart', e => e.stopPropagation(), { passive: true })
    this.el.addEventListener('click', e => {
      e.stopPropagation()
      onHome()
    })
    document.body.appendChild(this.el)
  }

  readonly el = document.createElement('button')
  private plot = -1
  private shown = false

  /** the player's plot (-1: none, the button hides) and whether play is on screen */
  set(plot: number, shown: boolean) {
    if (plot !== this.plot) {
      this.plot = plot
      this.el.innerHTML = plot >= 0 ? `<i class="plot-home-icon"></i><span>My Plot <b>${plot + 1}</b></span>` : ''
    }
    const on = shown && plot >= 0
    if (on === this.shown) return
    this.shown = on
    this.el.classList.toggle('hidden', !on)
  }
}
