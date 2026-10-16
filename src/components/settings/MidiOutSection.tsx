import { ChevronRight, Play } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { setMidiClock, setMidiOutput } from '../../lib/actions'
import { api, errorMessage } from '../../lib/api'
import { isMac } from '../../lib/platform'
import { clockSummary, useMidiClock } from '../../store/midiClock'
import { channelLabel, OWN_PORT_NAME, useMidiOut } from '../../store/midiOut'
import { toast } from '../../store/toasts'
import { cx, SectionLabel, Switch } from '../ui'

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 py-2.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-body">{label}</span>
        {hint && <span className="text-small text-pretty text-text3">{hint}</span>}
      </div>
      {children}
    </div>
  )
}

const CHANNELS = Array.from({ length: 16 }, (_, i) => i + 1)

const SELECT = 'h-8 max-w-[260px] rounded-lg border border-line2 bg-raised px-2 text-ui text-text outline-none disabled:opacity-50'

/**
 * Settings › MIDI out: MIDI files sent to your DAW's selected track instead of played on Saga's sounds, and the project
 * tempo following the DAW's MIDI clock.
 */
export function MidiOutSection() {
  const output = useMidiOut((s) => s.output)
  const ports = useMidiOut((s) => s.ports)
  const ownPort = useMidiOut((s) => s.ownPort)
  // Ports come and go (a synth plugged in, loopMIDI opened), so they're listed afresh each time Settings opens.
  useEffect(() => {
    void useMidiOut.getState().load()
    void useMidiClock.getState().load()
  }, [])
  const missing = output?.port != null && !ports.includes(output.port)

  return (
    <section>
      <SectionLabel className="pb-1">MIDI out</SectionLabel>
      <Row
        label="Send MIDI files to your DAW"
        hint="Their notes play on the instrument of your DAW's selected track instead of Saga's sounds. If that track is recording, it records them too."
      >
        <Switch checked={output?.enabled ?? false} disabled={!output} onChange={(enabled) => void setMidiOutput({ enabled })} />
      </Row>
      <Row
        label="Port"
        hint={
          ownPort
            ? `Your DAW lists Saga as a MIDI input named “${OWN_PORT_NAME}”. You can pick another port instead, like a synth.`
            : "Windows can't make a port for Saga. Make one with loopMIDI, then pick it here and as a MIDI input in your DAW."
        }
      >
        <select
          aria-label="MIDI port"
          disabled={!output}
          value={output?.port ?? ''}
          onFocus={() => void useMidiOut.getState().load()}
          onChange={(e) => void setMidiOutput({ port: e.target.value || null })}
          className={SELECT}
        >
          {ownPort ? (
            <option value="">{OWN_PORT_NAME} (made by Saga)</option>
          ) : (
            output?.port == null && (
              <option value="" disabled>
                {ports.length ? 'Pick a port' : 'No MIDI ports'}
              </option>
            )
          )}
          {missing && <option value={output.port ?? ''}>{output.port} (not connected)</option>}
          {ports.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </Row>
      <Row
        label="Channel"
        hint="Channel 1 suits most DAW tracks and synths. The file's own channels keep a drum part on channel 10, for a General MIDI synth."
      >
        <select
          aria-label="MIDI channel"
          disabled={!output}
          value={output?.channel ?? ''}
          onChange={(e) => void setMidiOutput({ channel: e.target.value ? Number(e.target.value) : null })}
          className={SELECT}
        >
          <option value="">{channelLabel(null)}</option>
          {CHANNELS.map((c) => (
            <option key={c} value={c}>
              {channelLabel(c)}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Check it" hint="Plays a C major chord through the port. You should hear it on your DAW's selected track.">
        <button
          type="button"
          disabled={!output?.enabled}
          onClick={() => api.testMidiOutput().catch((e) => toast(errorMessage(e)))}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line2 bg-raised px-3 text-ui text-text hover:bg-raised2 disabled:opacity-50"
        >
          <Play size={14} /> Play a chord
        </button>
      </Row>
      <FollowTempo />
    </section>
  )
}

/** The project tempo following the MIDI clock a DAW sends, and the port it comes in on. */
function FollowTempo() {
  const clock = useMidiClock((s) => s.clock)
  const ports = useMidiClock((s) => s.ports)
  const ownPort = useMidiClock((s) => s.ownPort)
  const missing = clock?.port != null && !ports.includes(clock.port)

  return (
    <>
      <Row
        label="Follow your DAW's tempo"
        hint="The project tempo follows the MIDI clock your DAW sends while it plays, so Sync and MIDI files keep to its tempo without you typing it in."
      >
        <Switch checked={clock?.follow ?? false} disabled={!clock} onChange={(follow) => void setMidiClock({ follow })} />
      </Row>
      {clock?.follow && <ClockHeard />}
      <Row
        label="Clock from"
        hint={
          ownPort
            ? `Your DAW lists Saga as a MIDI output named “${OWN_PORT_NAME}”. Send clock to it as below.`
            : 'Make a second port with loopMIDI, just for clock. Pick it here, and send clock to it as below.'
        }
      >
        <select
          aria-label="MIDI clock port"
          disabled={!clock}
          value={clock?.port ?? ''}
          onFocus={() => void useMidiClock.getState().load()}
          onChange={(e) => void setMidiClock({ port: e.target.value || null })}
          className={SELECT}
        >
          {ownPort ? (
            <option value="">{OWN_PORT_NAME} (made by Saga)</option>
          ) : (
            clock?.port == null && (
              <option value="" disabled>
                {ports.length ? 'Pick a port' : 'No MIDI ports'}
              </option>
            )
          )}
          {missing && <option value={clock.port ?? ''}>{clock.port} (not connected)</option>}
          {ports.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </Row>
      <ClockSetup port={ownPort ? OWN_PORT_NAME : (clock?.port ?? 'your loopMIDI port')} />
    </>
  )
}

/** Whether the DAW's clock is coming in, as it changes, so a DAW that isn't set up doesn't look like one that's stopped. */
function ClockHeard() {
  const status = useMidiClock((s) => s.status)
  const heard = status.state === 'running'
  return (
    <p role="status" className="m-0 -mt-1 flex items-start gap-2 pb-2.5 text-small text-pretty text-text2">
      <span aria-hidden="true" className={cx('mt-[5px] size-1.5 shrink-0 rounded-full', heard ? 'bg-accent' : 'border border-text3')} />
      {clockSummary(status)}
    </p>
  )
}

/** Where each DAW sends clock from. Logic is checked against the real thing; the others follow their manuals. */
function dawSteps(port: string): [daw: string, step: ReactNode][] {
  const name = <b className="font-medium text-text">{port}</b>
  return [
    ...(isMac
      ? ([['Logic Pro', <>File › Project Settings › Synchronization › MIDI: tick Clock in the {name} row.</>]] as [string, ReactNode][])
      : []),
    ['Ableton Live', <>Settings › Link, Tempo & MIDI: turn on Sync for the {name} output.</>],
    ['Cubase', <>Transport › Project Synchronization Setup: tick {name} under MIDI Clock Destinations.</>],
    ['FL Studio', <>Options › MIDI settings: pick {name} under Output and turn on Send master sync.</>]
  ]
}

/** How to send clock from each DAW, open by itself while Saga waits for clock, until it's opened or closed by hand. */
function ClockSetup({ port }: { port: string }) {
  const waiting = useMidiClock((s) => s.status.state === 'waiting')
  const [chosen, setOpen] = useState<boolean | null>(null)
  const open = chosen ?? waiting
  return (
    <div className="pb-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="clock-setup"
        onClick={() => setOpen(!open)}
        className="-ml-1.5 flex items-center gap-1.5 rounded-md px-1.5 py-1 text-small text-text2 hover:bg-raised hover:text-text"
      >
        <ChevronRight size={14} aria-hidden="true" className={cx('text-text3 transition-transform duration-150', open && 'rotate-90')} />
        How to send clock from your DAW
      </button>
      {open && (
        <div id="clock-setup" className="flex flex-col gap-2 pt-1.5 pb-1 pl-6 text-small text-pretty text-text2">
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            {dawSteps(port).map(([daw, step]) => (
              <div key={daw} className="contents">
                <dt className="font-medium text-text">{daw}</dt>
                <dd className="m-0">{step}</dd>
              </div>
            ))}
          </dl>
          <p className="m-0 text-text3">
            Send clock only, not MTC or MMC. DAWs send clock only while they play, so press play after changing the tempo there.
          </p>
        </div>
      )}
    </div>
  )
}
