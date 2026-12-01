import { useAgent } from "agents/react"
import type { SourceState } from "@/video-source"

// Only status travels over this read-only connection. Commands remain authenticated HTTP.
// The socket reconnects by itself; the caller decides when a dropped connection is a failure.
export function LivePreparation({
  id,
  onState,
  onOpen,
  onDrop,
  onReconcile,
}: {
  id: string
  onState: (state: SourceState) => void
  onOpen: () => void
  onDrop: () => void
  onReconcile: () => void
}) {
  useAgent<SourceState>({
    agent: "VideoSource",
    basePath: `api/jobs/${id}/live`,
    onStateUpdate(state) {
      if (state.job?.id === id) onState(state)
      else onReconcile()
    },
    onOpen,
    onClose: onDrop,
    onError: onDrop,
  })
  return null
}
