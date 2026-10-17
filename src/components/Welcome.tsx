import { Folder } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import type { SuggestedFolder } from '../lib/types'
import { reviewFolders } from './AddFolders'
import { chooseFolders } from './Sidebar'
import { Button, SectionLabel } from './ui'

/** First run: no folders in the library yet. */
export function Welcome() {
  const [suggested, setSuggested] = useState<SuggestedFolder[]>([])
  const [picked, setPicked] = useState<Record<string, boolean>>({})

  useEffect(() => {
    api
      .suggestedFolders()
      .then((list) => {
        setSuggested(list)
        setPicked(Object.fromEntries(list.map((f) => [f.path, true])))
      })
      .catch(() => {})
  }, [])

  const chosen = suggested.filter((f) => picked[f.path]).map((f) => f.path)

  return (
    <div className="flex min-h-0 flex-1 items-start justify-center overflow-y-auto px-10 pt-[9vh] pb-10">
      <div className="flex w-full max-w-[560px] flex-col gap-7">
        <div className="flex flex-col gap-3">
          <h1 className="m-0 text-display font-semibold tracking-[-0.01em]">Point Saga at your samples.</h1>
          <p className="m-0 max-w-[480px] text-body text-pretty text-text2">
            Saga indexes folders where they already are. Nothing gets moved or copied, files are only renamed when you ask, and you can
            browse while it reads tempo, key and waveforms.
          </p>
        </div>

        <div className="flex h-[132px] flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-line3 bg-panel">
          <Folder size={24} strokeWidth={1.5} className="text-text4" aria-hidden="true" />
          <div className="flex items-center gap-2.5 text-body text-text2">
            <span>Drop folders or drives here</span>
            <span className="text-text3">or</span>
            <Button onClick={() => void chooseFolders()}>Choose folders…</Button>
          </div>
        </div>

        {suggested.length > 0 && (
          <div className="flex flex-col gap-1">
            <SectionLabel className="pb-1.5">Found on this computer</SectionLabel>
            {suggested.map((f) => (
              <label key={f.path} className="flex h-10 items-center gap-3 rounded-lg border border-line bg-panel px-3">
                <input
                  type="checkbox"
                  checked={!!picked[f.path]}
                  onChange={(e) => setPicked((p) => ({ ...p, [f.path]: e.target.checked }))}
                  className="h-4 w-4"
                />
                <span className="min-w-0 flex-1 truncate font-mono text-small">{f.path}</span>
                <span className="text-small text-text3">{f.label}</span>
              </label>
            ))}
            <Button variant="primary" disabled={chosen.length === 0} onClick={() => void reviewFolders(chosen)} className="mt-3 w-full">
              Add {chosen.length === 1 ? 'this folder' : `${chosen.length} folders`}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
