import { useEffect, useRef, useState, type ReactNode } from 'react'
import { create } from 'zustand'
import { Button, Modal, ModalFooter, ModalHeader, TextInput } from './ui'

interface PromptRequest {
  title: string
  placeholder?: string
  initial?: string
  confirm: string
  onSubmit: (value: string) => void
}

interface PromptState {
  request: PromptRequest | null
  ask: (r: PromptRequest) => void
  close: () => void
}

export const usePrompt = create<PromptState>((set) => ({
  request: null,
  ask: (request) => set({ request }),
  close: () => set({ request: null })
}))

export function PromptHost() {
  const request = usePrompt((s) => s.request)
  const close = usePrompt((s) => s.close)
  const [value, setValue] = useState('')
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (request) {
      setValue(request.initial ?? '')
      requestAnimationFrame(() => input.current?.select())
    }
  }, [request])

  if (!request) return null
  const submit = () => {
    const v = value.trim()
    if (!v) return
    request.onSubmit(v)
    close()
  }
  return (
    <Modal
      as="form"
      label={request.title}
      onClose={close}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
      className="w-[380px] gap-4 p-5"
    >
      <label className="flex flex-col gap-3">
        <span className="text-title font-semibold">{request.title}</span>
        <TextInput ref={input} value={value} onChange={(e) => setValue(e.target.value)} placeholder={request.placeholder} />
      </label>
      <ModalFooter>
        <Button variant="subtle" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!value.trim()}>
          {request.confirm}
        </Button>
      </ModalFooter>
    </Modal>
  )
}

interface ConfirmRequest {
  title: string
  body: ReactNode
  confirm: string
  /** The action takes something away. */
  danger?: boolean
  onConfirm: () => void
  /** A second way forward, beside Cancel, such as "Keep them and quit". */
  alternative?: { label: string; onSelect: () => void }
}

interface ConfirmState {
  request: ConfirmRequest | null
  ask: (r: ConfirmRequest) => void
  close: () => void
}

export const useConfirm = create<ConfirmState>((set) => ({
  request: null,
  ask: (request) => set({ request }),
  close: () => set({ request: null })
}))

export function ConfirmHost() {
  const request = useConfirm((s) => s.request)
  const close = useConfirm((s) => s.close)
  const confirm = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (request) requestAnimationFrame(() => confirm.current?.focus())
  }, [request])

  if (!request) return null
  return (
    <Modal alert label={request.title} onClose={close} className="w-[400px] gap-5 p-5">
      <ModalHeader title={request.title}>{request.body}</ModalHeader>
      <ModalFooter>
        <Button variant="subtle" onClick={close}>
          Cancel
        </Button>
        {request.alternative && (
          <Button
            onClick={() => {
              request.alternative!.onSelect()
              close()
            }}
          >
            {request.alternative.label}
          </Button>
        )}
        <Button
          ref={confirm}
          variant={request.danger ? 'danger' : 'primary'}
          onClick={() => {
            request.onConfirm()
            close()
          }}
        >
          {request.confirm}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
