import FPS from './fps'
import Hotbar from './hotbar'
import Hud from './hud'
import InventoryScreen from './inventory'
import ContainerScreen from './container'
import { BACKPACK_SIZE } from '../../../server/src/sim/items.ts'
import { CHEST_SIZE } from '../../../server/src/sim/chests.ts'
import { armorTotals } from '../../../server/src/sim/combat.ts'
import Minimap from './minimap'
import WorldMap from './worldmap'
import WaypointLabels from './waypoints'
import MapTiles from '../map/tiles'
import Waypoints from '../waypoints'
import EnterScreen from './enterScreen'
import { B, BLOCK_DEFS, containerSize } from '../../../server/src/sim/blocks.ts'
import { getItem } from '../items'
import { shownEffects } from '../../../server/src/sim/effects.ts'
import { installTooltips } from './tooltip'
import Control from '../control'
import Joystick, { touchActions } from './joystick'
import SignEditor from './sign'
import ChatBox from './chat'
import { fitLayout, fitLayoutNow, setGuiScale } from './layout'
import OptionsScreen from './options'
import { actionsOfEvent, keyName, keybinds } from '../keybinds'
import { DIST_KEY, options, type ChangeSource, type OptionKey, type Options } from './options/store'
import { terrainUniforms } from '../voxel/material'
import { isMobile, onTouchMode } from '../utils'
import * as THREE from 'three'
import Network, { CLOSE_AFK, CLOSE_REPLACED, WorldBusyError, isBadInvite, isWorldFull, isWorldInactive, isWorldMissing, isWorldPrivate, type WorldTarget } from '../network'
import { ApiError, quickPlay, type QuickPick } from '../network/api'
import PlotButton from './plot'
import VoxelTerrain from '../voxel'
import GameWorld from '../world'
import { boxity, type SettingKey } from '../bloxity'
import { DEFAULT_GRAPHICS, presetOf, quality, qualityFromSetting } from '../bloxity/quality'
import { LOBBY_SPAWN } from '../../../server/src/sim/plots.ts'
import type { InvOp } from '../inventory'

type Spawn = { x: number; y: number; z: number }

/** send the waypoint list to the server at most this often (ms) */
const WAYPOINT_SYNC_MS = 500
/** this device's player has flown in creative (then the "how to fly" hint is not shown again) */
const FLOWN_KEY = 'minebuild-flown'
const hasFlown = () => {
  try {
    return localStorage.getItem(FLOWN_KEY) === '1'
  } catch {
    return false
  }
}
const markFlown = () => {
  try {
    localStorage.setItem(FLOWN_KEY, '1')
  } catch {
    // private mode: the hint just shows again
  }
}
/** this device's player has found Creative's sun / moon (then its hint is not shown again) */
const SKY_FOUND_KEY = 'minebuild-sky-found'
const skyFound = () => {
  try {
    return localStorage.getItem(SKY_FOUND_KEY) === '1'
  } catch {
    return false
  }
}
const markSkyFound = () => {
  try {
    localStorage.setItem(SKY_FOUND_KEY, '1')
  } catch {
    // private mode: the hint just shows again
  }
}

export default class UI {
  constructor(terrain: VoxelTerrain, control: Control, network: Network, world: GameWorld, renderer?: THREE.WebGLRenderer) {
    this.terrain = terrain
    this.network = network
    this.control = control
    this.world = world
    this.fps = new FPS(renderer)
    this.fps.viewChunks = () => terrain.radius
    // inventory changes go through the world: server-checked in multiplayer
    const ops = (op: InvOp) => world.invOp(op)
    this.hotbar = new Hotbar(control.inventory, ops)
    this.hud = new Hud(control.survival)
    control.inventory.onChange(() => this.hud.setArmor(armorTotals(control.inventory.equip).points))
    this.inventoryScreen = new InventoryScreen(control.inventory, ops)
    // the screen over the land being made when a world opens (no standing in an empty sky), and over a
    // long jump (respawn, gate, island) to land not drawn yet
    this.enterScreen = new EnterScreen(terrain, control)
    control.onFar = (x, z) => this.playing && this.enterScreen.showIfNeeded(x, z)
    // Plot Build: the My Plot button (H too); a block the player may not touch says why
    this.plotButton = new PlotButton(() => this.goToPlot())
    world.onPlot = i => this.plotButton.set(world.plots ? i : -1, this.playing)
    control.onRefused = () => this.plotRefused()
    installTooltips()
    this.backpackScreen = new ContainerScreen(control.inventory, ops, {
      title: 'Backpack',
      space: 'pack',
      size: BACKPACK_SIZE,
      slots: () => control.inventory.pack,
      locked: () => control.inventory.openPack
    })
    this.chestScreen = new ContainerScreen(control.inventory, ops, {
      title: n => (world.chest && this.terrain.getBlock(...(world.chest.key.split(',').map(Number) as [number, number, number])) === B.barrel ? 'Barrel' : n > CHEST_SIZE ? 'Large Chest' : 'Chest'),
      space: 'chest',
      size: CHEST_SIZE * 2,
      slots: () => world.chest?.slots ?? null
    })
    // content phase 11: a launcher / dropper / crafter (3 x 3), a funnel or a funnel cart (5)
    const machineTitle = () => {
      const key = world.chest?.key ?? ''
      if (key[0] === 'c') return 'Cart with Funnel'
      const id = this.terrain.getBlock(...(key.split(',').map(Number) as [number, number, number]))
      return getItem(BLOCK_DEFS[id]?.name)?.name ?? 'Machine'
    }
    this.machineScreen = new ContainerScreen(control.inventory, ops, { title: machineTitle, space: 'chest', size: 9, slots: () => world.chest?.slots ?? null, cls: 'machine9-screen' })
    this.funnelScreen = new ContainerScreen(control.inventory, ops, { title: machineTitle, space: 'chest', size: 5, slots: () => world.chest?.slots ?? null, cls: 'machine5-screen' })
    // while an inventory / chest / machine screen is open the touch buttons shrink to a close button:
    // one class on .touch-ui, set when a screen shows or hides (a body:has(...) rule for this made the
    // browser restyle the whole page on every open and close, a 40 ms stall on phones)
    const invOpen = () => document.querySelector('.touch-ui')?.classList.toggle('inv-open', !!document.querySelector('.inv-screen:not(.hidden)'))
    const invWatch = new MutationObserver(invOpen)
    document.querySelectorAll('.inv-screen').forEach(el => invWatch.observe(el, { attributes: true, attributeFilter: ['class'] }))
    world.onCartOpen = size => {
      if (!this.playing || this.anyScreenOpen()) return
      const screen = size === 5 ? this.funnelScreen : this.chestScreen
      if (!screen.show()) return
      control.audio.playSound('wood')
      boxity.screen('panel')
      !isMobile && control.control.unlock()
    }
    // burning: flames lick up the screen
    this.burnEl.className = 'burn-overlay hidden'
    document.body.appendChild(this.burnEl)
    this.joystick = new Joystick(control, (renderer?.domElement ?? document.querySelector('canvas')) as HTMLCanvasElement)
    // mod-style map and waypoints (Plot Build never previews land: its ground is made, not generated, so
    // the map's worker is not started; MapTiles.wantPreview starts it if a map ever asks)
    this.mapTiles = new MapTiles(terrain)
    this.waypoints = new Waypoints()
    this.minimap = new Minimap(this.mapTiles, control, world, network, this.waypoints)
    this.worldMap = new WorldMap(this.mapTiles, control, network, this.waypoints)
    this.labels = new WaypointLabels(control.camera, this.waypoints)
    document.body.classList.toggle('mobile', isMobile)
    // touch <-> mouse while playing (a touch screen laptop, DevTools' device toolbar): swap the controls
    onTouchMode(touch => {
      fitLayoutNow()
      if (touch) {
        // the mouse lock goes without opening the pause menu (pointerlockchange sees touch mode)
        if (document.pointerLockElement) document.exitPointerLock()
        if (this.playing) {
          this.joystick.init()
          this.joystick.setVisible(!this.menuOpen)
        }
      } else this.joystick.setVisible(false)
    })
    // the HUD fits every screen; touch controls size to it
    fitLayout()
    // multiplayer: the player's own changes go to the server (saved with their progress)
    let syncTimer: ReturnType<typeof setTimeout> | null = null
    this.waypoints.onChange(byPlayer => {
      if (!byPlayer || !network.connected || syncTimer) return
      syncTimer = setTimeout(() => {
        syncTimer = null
        if (network.connected) network.sendWaypoints(this.waypoints.list)
      }, WAYPOINT_SYNC_MS)
    })

    this.crossHair.className = 'cross-hair hidden'
    this.crossHair.innerHTML = '+'
    // the attack indicator: fills up again after each swing (hidden when ready)
    this.chargeEl.className = 'attack-charge hidden'
    this.chargeEl.appendChild(document.createElement('div'))
    this.crossHair.appendChild(this.chargeEl)
    document.body.appendChild(this.crossHair)
    this.hotbar.setVisible(false)
    this.refreshTitleButtons()

    // the start menu is the first screen Boxity sees
    boxity.screen('menu')

    // the pause menu's Resume (on the title Play is the Quick Join button)
    this.play?.addEventListener('click', () => {
      if (!this.playing) void this.quickJoinFromTitle()
      else if (isMobile) this.onPlay()
      else control.control.lock()
    })

    // Plot Build is the game's one mode (the user, 2026-12-16): the title is one Play button (style.css
    // body.plot-game)
    document.body.classList.add('plot-game')
    this.quickJoinBtn?.addEventListener('click', () => void this.quickJoinFromTitle())

    // a world open on another server: keep retrying, the player can retry now or give up
    this.busyEl.className = 'busy-panel world-busy hidden'
    this.busyEl.innerHTML = `
      <div class="busy-box">
        <div class="busy-title">Your world is busy on another server, retrying...</div>
        <div class="busy-world"></div>
        <div class="busy-next"></div>
        <div class="busy-buttons">
          <button class="button busy-retry">Retry</button>
          <button class="button busy-cancel">Cancel</button>
        </div>
      </div>`
    document.body.appendChild(this.busyEl)
    this.busyEl.querySelector('.busy-retry')!.addEventListener('click', () => this.busyTarget && void this.joinWorld(this.busyTarget, { fromPanel: true }))
    this.busyEl.querySelector('.busy-cancel')!.addEventListener('click', () => {
      this.hideBusy()
      boxity.screen('menu')
    })

    // Plot Build: the game goes straight into a room's lobby as it loads. Boxity's Join button / an invite
    // (?roomId=): that room; otherwise the busiest room with a free plot (or a new room). A failure stays on
    // the title's Play button for a moment, then Play tries again
    setTimeout(() => {
      if (new URLSearchParams(location.search).get('roomId')) void this.joinWorld({})
      else void this.quickJoinFromTitle()
    }, 0)

    // server connection dropped: back to the start menu
    network.onDisconnect = code => {
      !isMobile && control.control.unlock()
      this.onExit()
      // kicked: say why (the title's Play button takes them back in)
      if (code === CLOSE_AFK || code === CLOSE_REPLACED) {
        const why =
          code === CLOSE_AFK
            ? `You were idle${network.afkMinutes >= 1 ? ` for ${network.afkMinutes} minute${network.afkMinutes === 1 ? '' : 's'}` : ''}, so you left the world to free your seat.`
            : 'You joined this world from another tab or device.'
        this.toast(why, 8000)
      }
    }
    network.onAfkWarn = seconds => this.toast(`You are idle: move or you will leave the world in ${seconds} s`)

    // in game: leave the room
    this.save?.addEventListener('click', () => this.onExit())

    // ---- Options (the menu's Options... button, ui/options), kept on this device
    this.optionsScreen = new OptionsScreen({
      graphics: { choice: () => quality.choice(), current: () => quality.get().name, choose: c => quality.choose(c), default: DEFAULT_GRAPHICS },
      touchActions: { get: () => touchActions(), set: v => this.setTouchActions(v) },
      fullscreen: { get: () => this.isFullscreen(), set: on => this.setFullscreen(on) },
      distance: { default: q => presetOf(q).renderDistance, max: q => presetOf(q).maxDistance },
      customizeSkin: boxity.isEmbedded() ? () => boxity.showCustomizer() : null,
      onOpen: () => boxity.screen('panel'),
      onClose: () => boxity.screen('menu')
    })
    this.setting?.addEventListener('click', () => this.optionsScreen.open())
    control.tapActions = touchActions() === 'tap'
    // what each option does: now, and whenever one changes
    const applyOptions = (o: Readonly<Options>, changed: readonly OptionKey[] | null, from: ChangeSource) => {
      const has = (k: OptionKey) => !changed || changed.includes(k)
      if (has('fov')) control.setFov(o.fov)
      if (has('distLow') || has('distMedium') || has('distHigh')) this.applyDistance()
      if (has('gui')) setGuiScale(o.gui)
      if (has('showFps')) this.fps.setVisible(o.showFps)
      if (has('master')) control.audio.setMasterVolume(o.master / 100)
      if (has('music')) {
        control.audio.setMusicVolume(o.music / 100)
        control.audio.setDisabled(o.music === 0)
      }
      if (has('sfx')) control.audio.setEffectsVolume(o.sfx / 100)
      if (has('sensitivity')) control.control.pointerSpeed = o.sensitivity / 100
      if (has('invert')) control.control.invertY = o.invert
      if (has('minimap')) this.minimap.setEnabled(o.minimap)
      if (has('chat')) this.chat.setShown(this.playing && this.network.connected && o.chat)
      // the player's own changes go to Boxity's settings as well (Boxity's own come in as 'boxity')
      if (!changed || from !== 'player') return
      const out: Partial<Record<SettingKey, number | boolean>> = {}
      if (has('master')) out.master_volume = o.master
      if (has('music')) out.music_volume = o.music
      if (has('showFps')) out.show_fps = o.showFps
      if (has('sensitivity')) out.camera_sensitivity = o.sensitivity / 100
      if (Object.keys(out).length) boxity.setSetting(out)
    }
    applyOptions(options.get(), null, 'player')
    options.onChange(applyOptions)

    // quality preset (auto-detect, Boxity graphics_quality, or FPS drop) sets the view distance
    // a soft click for every button
    document.addEventListener('click', e => {
      if ((e.target as HTMLElement | null)?.closest?.('.button, button')) control.audio.playEffect('click')
    })
    this.terrain.regionRebuilds = quality.get().regionRebuilds
    this.terrain.setGrass(quality.get().grass)
    this.terrain.setFlowers3d(quality.get().flowers3d)
    this.terrain.setLod(quality.get().lodChunks)
    quality.onChange(p => {
      terrainUniforms.uPlantFar.value = p.plantDistance
      this.terrain.setGrass(p.grass)
      this.terrain.setFlowers3d(p.flowers3d)
      this.terrain.setLod(p.lodChunks)
      this.terrain.regionRebuilds = p.regionRebuilds
      this.terrain.setRadius(this.terrain.radius, p.meshMargin)
      this.applyDistance()
      this.optionsScreen?.levelChanged()
    })

    // ---- Boxity settings (strings) -> game
    boxity.onSetting.on(({ key, value }) => {
      switch (key) {
        case 'master_volume':
          options.set({ master: Math.round(parseFloat(value) || 0) }, 'boxity')
          break
        case 'music_volume':
          options.set({ music: Math.round(parseFloat(value) || 0) }, 'boxity')
          break
        case 'graphics_quality':
          quality.set(qualityFromSetting(value))
          break
        case 'show_fps':
          options.set({ showFps: value === 'true' }, 'boxity')
          break
        case 'camera_sensitivity': {
          // Boxity: 0.1 - 5 (a multiplier); the options: 10 - 300 %
          const s = parseFloat(value)
          options.set({ sensitivity: Number.isFinite(s) ? Math.round(s * 100) : 100 }, 'boxity')
          break
        }
        case 'fullscreen':
          this.boxityFullscreen = value === 'true'
          boxity.requestFullscreen(this.boxityFullscreen)
          this.optionsScreen.refresh()
          break
      }
    })

    // ---- Boxity auth: the ONE subscription drives the whole auth UI
    boxity.onUser.on(user => this.renderPlayer(user))
    // no Boxity at all (no SDK): no user event ever comes; the tag shows the guest name now
    this.renderPlayer(boxity.getUser())

    // ---- Boxity menu "Reset Character": instant respawn at the spawn point
    boxity.onRespawn.on(() => {
      if (!this.playing) return
      if (this.hud.deathOpen) this.hud.hideDeath()
      control.respawn(this.spawn.x, this.spawn.y, this.spawn.z)
    })

    // ---- survival: death and respawn
    control.survival.onDeath = () => this.onDie()
    this.hud.onRespawn = () => this.onRespawn()
    this.hud.onTitle = () => this.onExit()

    // ---- farming: hoe and bone meal
    control.onUse = (x, y, z) => world.useOn(x, y, z)
    control.onTrample = (x, y, z) => world.trample(x, y, z)
    // chairs: how to get up, the first few times
    let sitTips = 0
    control.onSit = on => {
      if (on && sitTips++ < 3) this.toast('Jump or Sneak to stand up')
    }
    // creative flight: say how it works the first few times (and remember the player found it: no more
    // "how to fly" hint as creative worlds start)
    let flyTips = 0
    control.onFly = on => {
      this.joystick.syncButtons()
      if (on) markFlown()
      if (on && flyTips++ < 3)
        this.toast(document.body.classList.contains('mobile') ? 'Flying: Jump rises, the down arrow sinks, Land drops' : 'Flying: hold Space to rise, Shift or V to go down, double-tap W to fly fast. Double-tap Space to drop')
    }

    this.toastEl.className = 'toast'
    document.body.appendChild(this.toastEl)

    // ---- inventory / crafting screens
    control.onOpenCrafting = () => this.openInventory(3)
    const relock = () => {
      if (this.playing && !isMobile) control.control.lock()
    }
    // world chat (T): lines from the server; what this player types goes to everyone in the world
    this.chat.onClose = relock
    // signs: written when put up, or with a right-click on one
    this.signEditor.onClose = relock
    this.signEditor.onDone = (x, y, z, lines) => world.writeSign(x, y, z, lines)
    control.onEditSign = (x, y, z) => {
      if (!this.playing || this.anyScreenOpen()) return
      this.signEditor.open(x, y, z, world.signLines(x, y, z))
      boxity.screen('panel')
      !isMobile && control.control.unlock()
    }
    this.chat.onSend = text => {
      if (!network.sendChat(text)) this.toast('Chat works in multiplayer worlds')
    }
    // survival multiplayer: the server picks where we come back after dying (apart from the others)
    network.onSpawnSpot = (x, y, z) => {
      this.spawn = { x, y, z }
    }
    network.onChat = (line, own) => {
      if (!options.get().chat || !network.connected) return
      this.chat.add(line, own)
      if (!own && line.from && options.get().bubbles) network.remotePlayers.showLine(line.from, line.name, line.text)
    }
    this.joystick.onChat = () => this.openChat()
    this.joystick.onSky = () => this.toggleSky()
    // Creative multiplayer: someone moved the sky for everyone
    network.onSky = (by, night, mine) => {
      this.skyShown = null
      if (night === null || mine || !by || !this.playing) return
      this.toast(night ? `${by} brought the night: lights on!` : `${by} brought the morning`, 3000)
    }
    control.onOpenBackpack = () => {
      if (!this.playing || this.anyScreenOpen()) return
      world.invOp({ op: 'openPack' })
      if (!this.backpackScreen.show()) return
      boxity.screen('panel')
      !isMobile && control.control.unlock()
    }
    // chests: the world checks it (and asks the server in multiplayer), then the screen shows its slots
    let opening = false
    control.onOpenChest = async (x, y, z) => {
      if (!this.playing || this.anyScreenOpen() || opening) return
      opening = true
      const ok = await world.openChest(x, y, z)
      opening = false
      const here = this.terrain.getBlock(x, y, z)
      const screen = containerSize(here) === 9 ? this.machineScreen : containerSize(here) === 5 ? this.funnelScreen : this.chestScreen
      if (!ok || !this.playing || this.anyScreenOpen() || !screen.show()) return
      control.audio.playSound('wood')
      boxity.screen('panel')
      !isMobile && control.control.unlock()
    }
    this.inventoryScreen.onClose = relock
    this.backpackScreen.onClose = relock
    this.chestScreen.onClose = relock
    this.machineScreen.onClose = relock
    this.funnelScreen.onClose = relock
    this.worldMap.onClose = relock
    this.joystick.onInventory = () => {
      if (this.anyScreenOpen()) this.closeScreens()
      else this.openInventory(2)
    }
    this.joystick.onPause = () => {
      this.closeScreens()
      this.onPause()
    }
    this.joystick.onMap = () => {
      if (this.worldMap.isOpen) this.worldMap.close()
      else this.openWorldMap()
    }

    // keys (Options > Key Binds; defaults E inventory, M world map, B new waypoint, N minimap on / off,
    // F fullscreen; never P: Boxity's pause menu). Esc closes screens. Typing a name never triggers them.
    document.body.addEventListener('keydown', (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      const acts = actionsOfEvent(e)
      const inWorld = !!document.pointerLockElement && !control.survival.dead
      if (acts.includes('inventory')) {
        if (this.anyScreenOpen()) this.closeScreens()
        else if (inWorld) this.openInventory(2)
      }
      if ((acts.includes('chat') || (e.code === 'Slash' && !acts.length)) && inWorld && !this.anyScreenOpen()) {
        // the key itself is not typed into the box
        e.preventDefault()
        this.openChat()
      }
      if (acts.includes('map')) {
        if (this.worldMap.isOpen) this.worldMap.close()
        else if (inWorld && !this.anyScreenOpen()) this.openWorldMap()
      }
      if (acts.includes('waypoint') && inWorld) {
        const b = control.body
        this.waypoints.add('', b.x, b.y, b.z)
      }
      if (acts.includes('dayNight') && inWorld && !this.anyScreenOpen()) this.toggleSky()
      if (acts.includes('minimap') && this.playing) options.set({ minimap: !options.get().minimap })
      if (acts.includes('isleHome') && inWorld && this.world.plots && !this.anyScreenOpen()) this.goToPlot()
      if (e.key === 'Escape') this.closeScreens()
      if (acts.includes('fullscreen') && this.playing) this.setFullscreen(!this.isFullscreen())
    })

    this.exit?.addEventListener('click', () => this.onExit())

    // play / pause handler
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement) this.onPlay()
      else if (!this.anyScreenOpen() && !this.hud.deathOpen && this.playing && !isMobile) this.onPause()
    })

    document.addEventListener('contextmenu', e => e.preventDefault())

    // click the world to grab the mouse again
    document.querySelector('canvas')?.addEventListener('click', (e: Event) => {
      e.preventDefault()
      if (!this.playing || this.anyScreenOpen() || this.hud.deathOpen) return
      !isMobile && control.control.lock()
    })
  }

  terrain: VoxelTerrain
  fps: FPS
  hotbar: Hotbar
  hud: Hud
  inventoryScreen: InventoryScreen
  private burnEl = document.createElement('div')
  private burnShown = false
  private effectsTimer = 0

  /** flames on the screen while burning */
  setBurning(on: boolean) {
    if (on === this.burnShown) return
    this.burnShown = on
    this.burnEl.classList.toggle('hidden', !on)
  }
  backpackScreen: ContainerScreen
  chestScreen: ContainerScreen
  machineScreen: ContainerScreen
  funnelScreen: ContainerScreen
  joystick: Joystick
  /** world chat (T) */
  chat = new ChatBox()
  signEditor = new SignEditor()
  mapTiles: MapTiles
  waypoints: Waypoints
  minimap: Minimap
  worldMap: WorldMap
  labels: WaypointLabels
  /** the start / pause menu is showing */
  menuOpen = true
  /** a multiplayer join is running */
  private joining = false
  private busyEl = document.createElement('div')
  /** the world we keep trying while it is busy on another server */
  private busyTarget: WorldTarget | null = null
  private busyTimer: ReturnType<typeof setInterval> | null = null
  private busyAt = 0
  private toastEl = document.createElement('div')
  private toastTimer: ReturnType<typeof setTimeout> | null = null
  /** every shader the world may draw made now, while entering (set by main): not mid-play, when the
   *  first creature / dropped block / spark shows (a phone stalled a frame or more on each) */
  warmShaders: (() => void) | null = null
  network: Network
  control: Control
  world: GameWorld

  menu = document.querySelector('.menu')
  crossHair = document.createElement('div')
  private chargeEl = document.createElement('div')
  private chargeShown = -1

  // buttons
  play = document.querySelector('#play')
  setting = document.querySelector('#setting')
  exit = document.querySelector('#exit')
  save = document.querySelector('#save')
  /** the title's Play: one tap into the busiest room with a free plot */
  quickJoinBtn = document.querySelector<HTMLButtonElement>('#quick-join')
  /** a Quick Join from the title is running: its button shows the connection's state */
  private quickFromTitle = false
  /** Plot Build: back onto the player's own plot (My Plot, H) */
  goToPlot() {
    if (!this.playing) return
    const spot = this.world.plotHome()
    if (!spot) return
    this.control.teleport(spot.x, spot.y, spot.z)
    this.control.audio.playEffect('blink')
  }
  /** Plot Build: the My Plot button (top left) */
  plotButton: PlotButton
  /** when the player was last told a block is not theirs (once in a while, not on every frame of a press) */
  private refusedAt = 0

  /** Plot Build: a block off the player's plot was mined, placed or used: say whose it is not */
  private plotRefused() {
    const now = performance.now()
    if (now - this.refusedAt < 3000 || !this.world.plots) return
    this.refusedAt = now
    const code = isMobile ? '' : keybinds.get('isleHome')
    const key = code ? keyName(code) : ''
    const mine = this.world.plot
    this.toast(mine >= 0 ? `Not your plot! Build on Plot ${mine + 1}: ${key ? `press ${key}` : 'tap My Plot'} to go there` : 'You can only build on your own plot', 3000)
  }

  /** Plot Build: as the player comes in, which plot is theirs */
  private plotHint() {
    const mine = this.world.plot
    if (mine < 0) return
    const code = isMobile ? '' : keybinds.get('isleHome')
    const key = code ? keyName(code) : ''
    setTimeout(() => this.playing && this.toast(`Plot ${mine + 1} is yours: build anything there! ${key ? `Press ${key}` : 'Tap My Plot'} to go to it`, 6000), 900)
  }

  // player badge (Boxity identity)
  badge = document.querySelector('#player-badge')
  badgePfp = document.querySelector('#player-pfp') as HTMLImageElement | null
  badgeName = document.querySelector('#player-name')
  badgeGems = document.querySelector('#player-gems')

  /** the Options screen (ui/options) */
  optionsScreen: OptionsScreen
  /** Boxity's portal is full screen (embedded: the page itself never is) */
  private boxityFullscreen = false

  private isFullscreen() {
    return boxity.isEmbedded() ? this.boxityFullscreen : !!document.fullscreenElement
  }

  /** full screen: Boxity's portal when embedded, else the page */
  private setFullscreen(on: boolean) {
    if (boxity.isEmbedded()) {
      this.boxityFullscreen = on
      boxity.requestFullscreen(on)
      this.optionsScreen.refresh()
    } else if (on && !document.fullscreenElement) document.body.requestFullscreen?.().catch(() => {})
    else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {})
  }

  /** touch actions: Attack / Use buttons, or tap & hold the world (kept on this device) */
  private setTouchActions(v: 'buttons' | 'tap') {
    this.joystick.setActions(v)
    this.control.tapActions = v === 'tap'
    try {
      localStorage.setItem('mc-touch-actions', v)
    } catch {
      // storage blocked: for this visit only
    }
  }

  playing = false
  spawn: Spawn = { x: 0.5, y: 64, z: 0.5 }

  // ------------------------------------------------------------ worlds

  /**
   * The render distance: the Options' distance for the graphics level in use (each level keeps its
   * own, up to its top: quality.ts). LOW's short view (a slow phone at its lowest resolution) wins.
   */
  private applyDistance() {
    const p = quality.get()
    const chosen = options.get()[DIST_KEY[p.name]]
    const r = p.short ? Math.min(chosen, p.renderDistance) : Math.min(chosen, p.maxDistance)
    this.terrain.setRadius(Math.max(2, Math.min(8, r)))
  }

  /** the screen over the land being made (entering a world, a long jump) */
  enterScreen: EnterScreen

  /** put the player into the loaded world (terrain already started); title: the world's name for the entering screen */
  private enterWorld(pos: Spawn, spawn: Spawn, title: string) {
    // the land round the player is made and drawn behind the entering screen (up already when the world
    // was chosen on this device; a multiplayer world: from here)
    this.enterScreen.show(title)
    this.spawn = spawn
    // the player's place first, and the land round it asked of the terrain worker at once: it generates
    // while the main thread builds the rest below (1.4 s on a slow phone that the worker used to sit out)
    this.control.respawn(pos.x, pos.y, pos.z)
    this.terrain.update()
    // the shaders (usually compiled in the title's idle moments already), then the creature models not
    // built on the title yet, a slice at a time between the arriving chunks (not when each first walks
    // into view)
    this.warmShaders?.()
    this.inventoryScreen.warm()
    this.world.renderer.buildAllSoon()
    this.control.active = true
    this.control.paused = false
    this.enterScreen.start()
    this.onPlay()
  }

  /**
   * Join a room (matchmaker only: joinOrCreate with its worldId). A room busy on another server shows
   * the busy panel, which keeps retrying. fromPanel: a retry of the busy panel (one try each; the panel
   * is the retry loop). quick: Quick Play's pick (full: it picks again).
   */
  async joinWorld(target: WorldTarget, opts: { fromPanel?: boolean; quick?: boolean } = {}): Promise<'joined' | 'full' | 'failed'> {
    const fromPanel = !!opts.fromPanel
    if (this.joining || this.playing) return 'failed'
    this.joining = true
    // an invite's join (?roomId=) shows its state on the title's Play button too (Quick Play says its own)
    if (!this.quickFromTitle) this.quickSay('Connecting...')
    boxity.screen('lobby')
    try {
      const snap = await this.network.join(target, !fromPanel)
      // the player pressed Cancel on the busy panel while this try was running: stay out
      if (fromPanel && !this.busyTarget) {
        this.network.leave()
        this.quickSay(this.quickName())
        boxity.screen('menu')
        return 'failed'
      }
      this.hideBusy()
      this.world.stop()
      this.terrain.newWorld(snap.seed, [], true, snap.gen)
      this.mapTiles.clear()
      // saved progress: position and stats from the server, inventory arrives as 'inv_state'
      const w = snap.welcome
      // Plot Build: the player's own plot (world.stop above forgot the one the welcome told)
      this.world.plot = typeof w?.plot === 'number' ? w.plot : -1
      this.waypoints.set(w?.waypoints ?? [])
      // (the server always says; the lobby's middle otherwise)
      const spawn = w?.spawn ?? { ...LOBBY_SPAWN }
      this.enterWorld(w?.pos ?? spawn, spawn, w?.publicName || w?.world || 'Plot Build')
      if (w?.survival) this.control.survival.load(w.survival)
      // the room's game mode (creative: the server runs it so too)
      this.world.setCreative(snap.mode === 'creative')
      this.dueFlyHint()
      if (this.world.plots) this.plotHint()
      if (w && !w.persistent) console.log('[multiplayer] playing as a guest: progress on this server is not saved')
      if (!this.quickFromTitle) this.quickSay(this.quickName())
      !isMobile && this.control.control.lock()
      return 'joined'
    } catch (e) {
      if (e instanceof WorldBusyError) {
        // still busy: (re)start the panel's countdown, unless the player gave up meanwhile
        if (!fromPanel || this.busyTarget) this.showBusy(target, e.worldId)
        return 'failed'
      }
      if (fromPanel) this.hideBusy()
      // full: Quick Play picks another room
      if (isWorldFull(e) && opts.quick) return 'full'
      console.error('[multiplayer] could not connect', e)
      const short = isWorldMissing(e)
        ? 'Room Not Found'
        : isBadInvite(e)
          ? 'Invalid Code'
          : isWorldFull(e)
            ? 'Room Full'
            : isWorldInactive(e)
              ? 'Room Inactive'
              : isWorldPrivate(e)
                ? 'Private Room'
                : 'Server Offline'
      boxity.screen('menu')
      this.quickSay(short, true)
      if (!this.quickFromTitle) setTimeout(() => this.quickSay(this.quickName()), 1800)
      return 'failed'
    } finally {
      this.joining = false
    }
  }

  /**
   * Quick Play: the server picks the busiest room with a free plot, or a new room is made when every
   * one is full. A room that filled up meanwhile: pick again.
   */
  async quickPlay(): Promise<'joined' | 'full' | 'failed'> {
    for (let attempt = 0; attempt < 3; attempt++) {
      let pick: QuickPick
      try {
        pick = await quickPlay([], 'plots')
      } catch (e) {
        this.quickSay(e instanceof ApiError && e.kind === 'offline' ? 'Could not reach the server' : 'Play is not available right now', true)
        return 'failed'
      }
      const target: WorldTarget = pick.worldId ? { worldId: pick.worldId } : { create: true, mode: 'plots', publicName: 'Plot Build' }
      this.quickSay(pick.worldId ? 'Joining a room...' : 'Opening a new room...')
      const r = await this.joinWorld(target, { quick: true })
      if (r !== 'full') return r
    }
    this.quickSay('Every room filled up just now. Try again in a moment.', true)
    return 'failed'
  }

  /** the Play button's own name (shown again when a join is done) */
  private quickName() {
    return 'Play'
  }

  /** the Quick Join button's one line while it works (its own name again when done) */
  private quickSay(text: string, bad = false) {
    const b = this.quickJoinBtn
    if (!b) return
    const name = b.querySelector('.quick-name')
    if (name) name.textContent = text
    b.classList.toggle('busy', text !== this.quickName())
    b.classList.toggle('bad', bad)
  }

  /**
   * The title's Play: the busiest room with a free plot, with one tap (Plot Build is online only). The
   * button says what is happening; a failure stays on it for a moment, then it is itself again.
   */
  async quickJoinFromTitle() {
    if (this.playing || this.joining || this.quickFromTitle) return
    if (!navigator.onLine) {
      this.quickSay('No internet', true)
      setTimeout(() => this.quickSay(this.quickName()), 1800)
      return
    }
    const b = this.quickJoinBtn
    this.quickFromTitle = true
    if (b) b.disabled = true
    this.quickSay('Finding a room...')
    boxity.screen('lobby')
    try {
      const r = await this.quickPlay()
      if (r === 'joined') this.quickSay(this.quickName())
      else {
        // the button keeps the reason for a moment (it reads "World Full", "Server Offline"...)
        await new Promise(res => setTimeout(res, 1800))
        this.quickSay(this.quickName())
      }
    } finally {
      this.quickFromTitle = false
      if (b) b.disabled = false
      if (!this.playing) boxity.screen('menu')
    }
  }

  /** the busy panel: tries again every 10 s on its own, Retry tries now */
  private showBusy(target: WorldTarget, worldId: string) {
    this.busyTarget = target
    this.busyAt = performance.now()
    this.busyEl.querySelector('.busy-world')!.textContent = worldId ? `World ${worldId}` : ''
    this.busyEl.classList.remove('hidden')
    boxity.screen('panel')
    if (this.busyTimer) return
    this.busyTimer = setInterval(() => {
      if (!this.busyTarget) return
      const left = Math.max(0, 10 - Math.floor((performance.now() - this.busyAt) / 1000))
      this.busyEl.querySelector('.busy-next')!.textContent = this.joining ? 'Trying...' : `Next try in ${left} s`
      ;(this.busyEl.querySelector('.busy-retry') as HTMLButtonElement).disabled = this.joining
      if (left === 0 && !this.joining) void this.joinWorld(this.busyTarget, { fromPanel: true })
    }, 250)
  }

  private hideBusy() {
    this.busyTarget = null
    if (this.busyTimer) clearInterval(this.busyTimer)
    this.busyTimer = null
    this.busyEl.classList.add('hidden')
  }

  private refreshTitleButtons() {
    // Leave Room only in game
    this.save?.classList.toggle('hidden', !this.playing)
  }

  // ------------------------------------------------------------ screens

  openInventory(size: 2 | 3) {
    if (!this.playing) return
    this.inventoryScreen.open(size)
    boxity.screen('panel')
    !isMobile && this.control.control.unlock()
  }

  /** the world chat's input (multiplayer only; Options > Chat Settings can hide the chat) */
  openChat() {
    if (!this.playing || this.anyScreenOpen() || this.control.survival.dead) return
    if (!this.network.connected) {
      this.toast('Chat works in multiplayer worlds')
      return
    }
    if (!options.get().chat) {
      this.toast('Chat is hidden (Options > Chat Settings)')
      return
    }
    this.chat.open()
    !isMobile && this.control.control.unlock()
  }

  openWorldMap() {
    if (!this.playing) return
    this.worldMap.open()
    boxity.screen('panel')
    !isMobile && this.control.control.unlock()
  }

  /** an inventory-like screen or the world map is open (the game is not paused) */
  anyScreenOpen() {
    return (
      this.chat.isOpen ||
      this.signEditor.isOpen ||
      this.inventoryScreen.isOpen ||
      this.backpackScreen.isOpen ||
      this.chestScreen.isOpen ||
      this.machineScreen.isOpen ||
      this.funnelScreen.isOpen ||
      this.worldMap.isOpen
    )
  }

  closeScreens() {
    this.chat.close(false)
    this.signEditor.close(false)
    this.inventoryScreen.close()
    this.backpackScreen.close()
    this.chestScreen.close()
    this.machineScreen.close()
    this.funnelScreen.close()
    this.worldMap.close()
  }

  /** a short message above the hotbar */
  toast(text: string, ms = 2800) {
    this.toastEl.textContent = text
    this.toastEl.classList.add('show')
    this.toastTimer && clearTimeout(this.toastTimer)
    this.toastTimer = setTimeout(() => this.toastEl.classList.remove('show'), ms)
  }

  /**
   * Creative's sun / moon (L, the touch button): the sky glides to the night and stays there (the lights
   * shine), or on to the morning. Multiplayer: the world's sky, for everyone in it.
   */
  toggleSky() {
    if (!this.playing || !this.world.creative || this.control.survival.dead) return
    const night = !this.world.skyIsNight()
    if (!this.world.goSky(night)) return
    markSkyFound()
    this.control.audio.playEffect('blink')
    const mobile = document.body.classList.contains('mobile')
    this.toast(night ? `Night falls: your lights shine. ${mobile ? 'Tap the sun' : 'L'} for the morning` : 'Good morning!', 3200)
    this.skyShown = null
  }

  /** the sun / moon button shows what a tap brings (checked each frame, drawn only when it changes) */
  private skyShown: boolean | null = null
  syncSky() {
    if (!this.playing || !this.world.creative) return
    const night = this.world.skyIsNight()
    if (night === this.skyShown) return
    this.skyShown = night
    this.joystick.setSkyNight(night)
  }

  /** a creative world is starting: say how to fly once the game is on (until the player has flown once) */
  private flyHintDue = false
  private dueFlyHint() {
    this.flyHintDue = this.world.creative && !hasFlown()
    this.skyHintDue = this.world.creative && !skyFound()
    this.skyShown = null
  }
  private skyHintDue = false

  /** The local player died: own death UI in the centre, Boxity countdown on Respawn. */
  onDie() {
    this.closeScreens()
    // mod-style: a waypoint where you died, so you can find your things
    const b = this.control.body
    this.waypoints.setDeath(b.x, b.y, b.z)
    this.crossHair.classList.add('hidden')
    this.hud.showDeath()
    !isMobile && this.control.control.unlock()
  }

  onRespawn() {
    // the room's spawn (the server picks it: network.onSpawnSpot)
    const at = this.spawn
    this.control.respawn(at.x, at.y, at.z)
    this.crossHair.classList.remove('hidden')
    !isMobile && this.control.control.lock()
  }

  /**
   * The name tag at the top right of the title screen (from onUserChanged): the Bloxity account's
   * name and picture, or the guest name with a GUEST mark. There is no Log in / Log out: the game
   * plays as whoever is signed in to Bloxity, else as a guest.
   */
  private renderPlayer(user: LegionUser | null) {
    const guest = user ? null : boxity.getGuest()
    const name = user ? user.displayName || user.username : boxity.guestName()
    const pfp = user ? user.pfp : guest?.pfp
    this.badge?.classList.remove('hidden')
    this.badge?.classList.toggle('guest', !user)
    this.badgeName && (this.badgeName.textContent = name)
    if (this.badgePfp) {
      this.badgePfp.src = pfp || ''
      this.badgePfp.classList.toggle('hidden', !pfp)
    }
    // no picture: the name's first letter in its place
    const initial = this.badge?.querySelector<HTMLElement>('#player-initial')
    if (initial) {
      initial.textContent = (name.replace(/^guest\s*/i, '')[0] || name[0] || '?').toUpperCase()
      initial.classList.toggle('hidden', !!pfp)
    }

    if (user) {
      void boxity.getFriends().then(friends => console.log(`[bloxity] ${friends.length} friends`))
      void boxity.getGemsBalance().then(gems => {
        if (!this.badgeGems) return
        this.badgeGems.textContent = `${gems.toLocaleString()} gems`
        this.badgeGems.classList.remove('hidden')
      })
    } else {
      this.badgeGems?.classList.add('hidden')
    }
  }

  onPlay = () => {
    if (!this.control.active) return
    // creative: how to fly, a moment after the game starts (players never found the double tap)
    if (this.flyHintDue) {
      this.flyHintDue = false
      setTimeout(() => {
        if (!this.playing || this.menuOpen || !this.world.creative || this.control.flying) return
        this.toast(document.body.classList.contains('mobile') ? 'To fly: tap Fly (or double-tap Jump)' : 'To fly: press Space twice quickly', 7000)
      }, 1200)
    } else if (this.skyHintDue) {
      // creative: the night and its lights, until the player has found the sun / moon
      this.skyHintDue = false
      setTimeout(() => {
        if (!this.playing || this.menuOpen || !this.world.creative || this.world.skyIsNight()) return
        this.toast(document.body.classList.contains('mobile') ? 'Tap the moon (top) for a night: see your lights shine' : 'Press L for a night: see your lights shine', 6000)
      }, 2500)
    }
    this.chat.setShown(this.network.connected && options.get().chat)
    if (isMobile) {
      this.joystick.init()
      this.joystick.setVisible(true)
    }
    this.menu?.classList.add('hidden')
    this.menu?.classList.remove('start')
    this.play && (this.play.innerHTML = 'Resume')
    this.crossHair.classList.remove('hidden')
    this.quickJoinBtn?.classList.add('hidden')
    this.hotbar.setVisible(true)
    this.hud.setVisible(true)
    this.minimap.setShown(true)
    this.plotButton.set(this.world.plots ? this.world.plot : -1, true)
    this.menuOpen = false
    this.control.paused = false
    if (!this.playing) {
      this.playing = true
      quality.playStarted()
      boxity.gameplayStart()
    }
    // (after playing is set: before it, the first pause menu of a world had no Save and Exit / Leave Server
    // on a phone, which comes back here only from Resume)
    this.refreshTitleButtons()
    if (!this.anyScreenOpen()) boxity.screen('gameplay')
  }

  onPause = () => {
    this.menuOpen = true
    this.menu?.classList.remove('hidden')
    this.crossHair.classList.add('hidden')
    // (the room keeps running while the menu is open)
    boxity.screen('menu')
  }

  onExit = () => {
    this.enterScreen.hide()
    this.closeScreens()
    this.chat.setShown(false)
    this.menuOpen = true
    this.minimap.setShown(false)
    this.labels.setShown(false)
    this.hud.hideDeath()
    this.network.connected && this.network.leave()
    this.control.active = false
    this.world.stop()
    this.terrain.stop()
    this.playing = false
    this.menu?.classList.remove('hidden')
    this.menu?.classList.add('start')
    this.plotButton.set(-1, false)
    this.quickJoinBtn?.classList.remove('hidden')
    this.hotbar.setVisible(false)
    this.joystick.setVisible(false)
    this.hud.setVisible(false)
    this.crossHair.classList.add('hidden')
    this.refreshTitleButtons()
    boxity.gameplayEnd()
    boxity.screen('menu')
  }

  update = () => {
    this.fps.update()
    // the effects list, four times a second (the DOM changes only when a second ticks)
    if (++this.effectsTimer >= 15) {
      this.effectsTimer = 0
      this.hud.setEffects(shownEffects(this.control.inventory.effects, this.world.time), this.playing)
    }
    this.hud.setAir(this.control.air / 15)
    // the attack indicator, in 16 steps (the DOM changes only when a step does)
    const step = this.playing ? Math.floor(this.control.attackCharge * 16) : 16
    if (step !== this.chargeShown) {
      this.chargeShown = step
      this.chargeEl.classList.toggle('hidden', step >= 16)
      ;(this.chargeEl.firstElementChild as HTMLElement).style.width = `${(step / 16) * 100}%`
    }
    // a screen opened over a drawn bow / raised shield / meal: it stops
    if (this.control.using && (!this.playing || this.anyScreenOpen() || this.menuOpen)) this.control.cancelUse()
    if (!this.playing) return
    this.minimap.update()
    this.worldMap.update()
    this.syncSky()
    const b = this.control.body
    const free = !this.menuOpen && !this.anyScreenOpen() && !this.hud.deathOpen
    this.labels.setShown(free)
    this.labels.update(b.x, b.y, b.z)
  }
}
