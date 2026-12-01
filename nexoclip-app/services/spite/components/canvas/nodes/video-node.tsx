'use client'

import { confirmDialog } from '@/components/ui/dialog-host'
import { withBasePath, withGenerationOutputBasePath } from '@/lib/base-path'
import { Position, NodeResizer, NodeProps, Handle, useReactFlow, useUpdateNodeInternals } from '@xyflow/react'
import { useParams } from 'next/navigation'
import { CaretDown, TextT, Image as ImageIcon, FilmStrip, CircleNotch, X, Check, ArrowsClockwise, Minus, Plus, Sparkle, Play } from '@phosphor-icons/react'
import { memo, useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import {
  GeneratorNodeToolbar,
  MediaQuickActions,
  NodePortDot,
  UNIFIED_RESIZER_HANDLE_STYLE,
  UNIFIED_RESIZER_LINE_STYLE,
} from './node-toolbar'
import { ChevronDown as LucideChevronDown, Clapperboard as LucideClapperboard, RefreshCw as LucideRefresh, Sparkles as LucideSparkles } from 'lucide-react'
import { GenerationGallery } from '../generation-gallery'
import { ShotSelector, type ShotOption } from './shot-selector'
import { useSceneShots } from './use-scene-shots'
import { Lightbox } from '../lightbox'
import { labelFromPrompt, DEFAULT_VIDEO_LABEL } from '@/lib/auto-name'
import { getVideoModels, getModelById, buildModelInput, type ModelConfig } from '@/lib/fal-models'
import { CREDIT_CONFIRM_THRESHOLD, formatCredits, formatCreditsShort, useGenerationCredits } from '@/lib/generation-credits'
import { resolveNodeMediaUrl, resolveNodeReferenceUrl } from '@/lib/node-media'
import { workspaceAssetIdFromUrl } from '@/lib/byteplus-trust'
import { resolveGenerationSettings, settingsForModelChange, minVideoDurationSeconds, maxVideoDurationSeconds } from '@/lib/generation-settings'
import { FIRST_POLL_DELAY_MS, GIVE_UP_AFTER_MS, isHiddenDocument, nextPollDelay } from '@/lib/generation-poll-schedule'
import { useNodeOwnershipLock } from '@/hooks/use-node-ownership-lock'
import { MAX_VIDEO_PROMPT_CHARS } from '@/lib/prompt-limits'
import { compileMentionsForModel } from '@/lib/mention-prompt'
import { buildNextShotPrompt, createLastFrameMention, type NextShotMention } from '@/lib/next-shot'
import { probeMediaDuration, referenceDurationError } from '@/lib/media-duration'
import { useProjectFolders } from '@/hooks/use-project-folders'
import { completeGenerationNode } from '@/lib/generation-node'
import { ConnectedInputs } from '../connected-inputs'
import { AddToFolderModal } from '../add-to-folder-modal'
import { captureVideoThumbnail } from '@/lib/video-thumbnail'
import { useCanvasCollaboration } from '../canvas-collaboration'
import { createLocalStateSyncGuard } from '@/lib/local-state-sync'
import { mentionStateKey } from '@/lib/mention-state'
import { getGenerationPersistenceGuard } from '@/lib/canvas-runtime-ui'
import { createGenerationStatusQuery, getGenerationPromptState, parseAspectRatio, resolveIncomingPrompt } from '@/lib/canvas-node-interactions'
import { GenerationFeedbackOverlay, getGenerationFeedbackState, isTerminalGenerationStatus, getTerminalGenerationToast } from './generation-feedback'

const VIDEO_MODELS = getVideoModels()
type GenerationStatus = 'idle' | 'submitting' | 'in_queue' | 'in_progress' | 'completed' | 'failed' | 'cancelled'

function ControlSelect({ value, disabled, section = 'model' }: {
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
  disabled?: boolean
  // Which part of the settings panel this control opens.
  section?: 'model' | 'resolution' | 'aspect' | 'duration'
}) {
  return (
    <button
      type="button"
      data-generation-setting={section}
      disabled={disabled}
      className="nodrag nopan flex h-7 items-center gap-1 rounded-lg bg-transparent px-1.5 text-[12px] font-medium text-zinc-800 transition-colors hover:bg-zinc-100 hover:text-zinc-950 disabled:cursor-not-allowed disabled:opacity-50"
      title="Choose model and open generation settings"
    >
      <span className="max-w-[165px] truncate">{value}</span>
      <LucideChevronDown size={13} strokeWidth={1.8} className="shrink-0 text-zinc-400" />
    </button>
  )
}

function StatusBadge({ status, progress }: { status: GenerationStatus; progress?: number }) {
  if (status === 'idle') return null
  
  const statusConfig: Record<GenerationStatus, { label: string; color: string }> = {
    idle: { label: '', color: '' },
    submitting: { label: 'Submitting...', color: 'text-blue-400' },
    in_queue: { label: 'In Queue', color: 'text-yellow-400' },
    in_progress: { label: progress ? `${Math.round(progress * 100)}%` : 'Generating...', color: 'text-accent' },
    completed: { label: 'Done', color: 'text-green-400' },
    failed: { label: 'Failed', color: 'text-red-400' },
    cancelled: { label: 'Cancelled', color: 'text-gray-400' },
  }

  const config = statusConfig[status]

  return (
    <div className={`flex items-center gap-1.5 text-[9px] font-mono ${config.color}`}>
      {(status === 'submitting' || status === 'in_queue' || status === 'in_progress') && (
        <CircleNotch size={10} className="animate-spin" />
      )}
      {status === 'completed' && <Check size={10} weight="bold" />}
      {status === 'failed' && <X size={10} weight="bold" />}
      {config.label}
    </div>
  )
}

function VideoNodeImpl({ id, data, selected }: NodeProps) {
  const params = useParams()
  // Route segment is [id], so the param is `id` (not `projectId`).
  const projectId = params.id as string
  const nodeLock = useNodeOwnershipLock(projectId, id)
  // Upscaler mode (only meaningful when modelId is 'topaz-video-upscale').
  // 'standard' hits the plug-n-play endpoint; 'creative' hits the
  // prompt-aware variant. Persists in node data so it survives reload.
  const [upscaleMode, setUpscaleMode] = useState<'standard' | 'creative'>(
    (data.upscaleMode as 'standard' | 'creative') || 'standard',
  )
  // Depth-map colouring. Grayscale is the raw depth data and the only variant
  // safe to feed into a depth-conditioned model; the colormaps are for when you
  // want the depth pass itself as a visual element.
  const [colormap, setColormap] = useState<string>((data.colormap as string) || 'grayscale')
  const [modelId, setModelId] = useState((data.modelId as string) || 'seedance-1.5')
  const [duration, setDuration] = useState((data.duration as string) || '')
  const [aspectRatio, setAspectRatio] = useState((data.aspectRatio as string) || '16:9')
  const [resolution, setResolution] = useState((data.resolution as string) || '')
  const [enableAudio, setEnableAudio] = useState((data.enableAudio as boolean | undefined) ?? true)
  const [draftMode, setDraftMode] = useState((data.draftMode as boolean) || false)
  const [extendMode, setExtendMode] = useState((data.extendMode as boolean) || false)
  const [editMode, setEditMode] = useState((data.editMode as boolean) || false)
  const [outputFormat, setOutputFormat] = useState<'mp4' | 'mov'>(data.outputFormat === 'mov' ? 'mov' : 'mp4')
  const [watermark, setWatermark] = useState((data.watermark as boolean) || false)
  const [returnLastFrame, setReturnLastFrame] = useState((data.returnLastFrame as boolean) || false)
  const [enableLoop, setEnableLoop] = useState((data.enableLoop as boolean) || false)
  // Kling 2.6 voice IDs — up to 2, comma-separated in the input box.
  // User pastes IDs they generated from fal's create-voice endpoint;
  // SPITE forwards them as voice_ids on submit. They reference voices
  // in the prompt with <<<voice_1>>> / <<<voice_2>>>.
  const [voiceIds, setVoiceIds] = useState((data.voiceIds as string) || '')
  // Video models are expensive enough (Seedance ≈ $4.50 per 5-sec clip,
  // Kling Pro variants higher) that we deliberately DON'T persist the
  // counter across reloads. Every session starts at 1, and bumping it
  // up has to be a conscious action — "I want 3 Seedance shots" should
  // require typing it in, not get inherited from a forgotten setting.
  // Image counters persist (cheaper, often-used in batches of 6).
  const [numVideos, setNumVideos] = useState(1)
  
  const [status, setStatus] = useState<GenerationStatus>('idle')
  const [progress, setProgress] = useState<number | undefined>()
  const [error, setError] = useState<string | null>(null)
  // Errors from an action in this session also go to a toast: the node's
  // error strip can sit under its control bar. Syncing a stored error from
  // node data calls setError directly, so a reload doesn't replay toasts.
  // Poll failures use the generation's terminal toast id, so the toast the
  // durable status effect raises for the same job replaces it.
  const reportError = (message: string, toastId = `${id}-error`, tone: 'error' | 'warning' = 'error') => {
    setError(message)
    if (tone === 'warning') toast.warning(message, { id: toastId, duration: 10000 })
    else toast.error(message, { id: toastId })
  }
  const [outputUrl, setOutputUrl] = useState<string | null>(resolveNodeMediaUrl({ outputUrl: data.outputUrl }) || null)
  const [generationId, setGenerationId] = useState<string | null>(null)
  // Timestamp of the most recent submission. Powers the relative-age
  // display in the right-side jobs panel.
  const [submittedAt, setSubmittedAt] = useState<number | undefined>(
    (data.submittedAt as number) || undefined,
  )
  // The exact fal queue path to poll, as told to us by the submit response.
  const [providerModel, setProviderModel] = useState<string | null>(null)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [isRenaming, setIsRenaming] = useState(false)
  const [folderModalOpen, setFolderModalOpen] = useState(false)
  const [folderType, setFolderType] = useState<'character' | 'prop' | 'location' | 'general'>('general')
  const [labelDraft, setLabelDraft] = useState('')

  const pollingRef = useRef<NodeJS.Timeout | null>(null)
  const announcedOutputRef = useRef(outputUrl)
  const lastAnnouncedGenerationRef = useRef<string | null>(null)
  const regenerationRef = useRef(false)
  // React state updates after this event; lock synchronous repeat clicks meanwhile.
  const submitInFlightRef = useRef(false)
  // Set true to immediately stop polling (cancel / unmount).
  const stopRef = useRef(false)
  const { getEdges, getNodes } = useReactFlow()
  const { addEdges, addNodes, createNextShot, patchNodeData, persistenceStatus, replaceShot, updateNodeData } = useCanvasCollaboration()
  const updateNodeInternals = useUpdateNodeInternals()
  const syncGuardRef = useRef(createLocalStateSyncGuard())
  // Collaboration methods are recreated when the shared canvas snapshot changes.
  // Keep persistence wrappers stable so those renders cannot reset generation polling.
  const patchNodeDataRef = useRef(patchNodeData)
  const updateNodeDataRef = useRef(updateNodeData)
  patchNodeDataRef.current = patchNodeData
  updateNodeDataRef.current = updateNodeData
  const patchPersistedNodeData = useCallback((patch: Record<string, unknown>) => {
    if (!syncGuardRef.current.allowsPersistence()) return
    patchNodeDataRef.current(id, patch)
  }, [id])
  // Automatic writes (job state, results, derived fields) stay out of undo:
  // Ctrl+Z must not revert a finished output or a job that is still running.
  const updatePersistedNodeData = useCallback((updater: (currentData: Record<string, unknown>) => Record<string, unknown>) => {
    if (!syncGuardRef.current.allowsPersistence()) return
    updateNodeDataRef.current(id, updater, { undoable: false })
  }, [id])
  const patchSystemNodeData = useCallback((patch: Record<string, unknown>) => {
    if (!syncGuardRef.current.allowsPersistence()) return
    patchNodeDataRef.current(id, patch, { undoable: false })
  }, [id])
  
  // Prompt text is read from the connected Text node at render and again
  // immediately before submission; this node never owns a prompt.
  const resolvedPrompt = resolveIncomingPrompt(id, getNodes(), getEdges())
  const promptState = getGenerationPromptState(id, getNodes(), getEdges())
  const generationPersistenceGuard = getGenerationPersistenceGuard(persistenceStatus)
  const { folders } = useProjectFolders(projectId)

  const [chainingNext, setChainingNext] = useState(false)
  const downstreamPromptNode = useMemo(() => {
    if (!outputUrl) return null
    const allNodes = getNodes()
    const selfNode = allNodes.find((n) => n.id === id)
    if (!selfNode) return null
    const candidates = allNodes
      .filter((n) => n.type === 'prompt' && n.position.y > selfNode.position.y + 80)
      .sort((a, b) => a.position.y - b.position.y)
    return candidates[0] || null
  }, [outputUrl, getNodes, id])

  const handleChainToNextPart = async () => {
    if (!outputUrl || !projectId || !downstreamPromptNode || chainingNext) return
    setChainingNext(true)
    try {
      const wsId = workspaceAssetIdFromUrl(outputUrl)
      const regRes = await fetch(withBasePath('/api/assets'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: outputUrl,
          type: 'video',
          filename: 'part-1-voice-ref.mp4',
          projectId,
        }),
      })
      const regJson = await regRes.json().catch(() => null)
      const registeredId = regJson?.id ? String(regJson.id) : null
      if (!regRes.ok || !registeredId) throw new Error('Gagal mendaftarkan video referensi')

      const folderName = `Ref-${String(data.label || 'Part-1').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'Part-1'}`
      const folderRes = await fetch(withBasePath('/api/folders'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: folderName,
          description: 'Voice & performance reference clip from previous part',
          type: 'general',
          assetIds: [registeredId],
          ...(wsId ? { workspaceAssetIds: { [registeredId]: wsId } } : {}),
          projectId,
        }),
      })
      const folderJson = await folderRes.json().catch(() => null)
      if (!folderRes.ok || !folderJson?.id) throw new Error('Gagal membuat folder referensi video')

      window.dispatchEvent(new Event('folders-changed'))

      const nextData = (downstreamPromptNode.data || {}) as Record<string, unknown>
      const prevMentions = Array.isArray(nextData.mentions) ? [...nextData.mentions] : []
      const newMention = {
        folderId: String(folderJson.id),
        name: folderName,
        selectedAssetIds: [registeredId],
        ...(wsId ? { selectedWorkspaceAssetIds: [wsId] } : {}),
      }
      const prevText = String(nextData.text || '')
      const mentionToken = `@${folderName}`
      const nextText = prevText.includes(mentionToken)
        ? prevText
        : `[VOICE & PERFORMANCE CONTINUITY: Match the exact voice timbre, speaking pace, and camera energy of ${mentionToken}.]\n${prevText}`

      patchNodeDataRef.current(downstreamPromptNode.id, {
        text: nextText,
        mentions: [...prevMentions.filter((m: { name?: string }) => m?.name !== folderName), newMention],
      })
      toast.success(`Chained! ${mentionToken} injected into ${String(nextData.label || 'next part')} to lock voice & style.`)
    } catch (err: any) {
      toast.error(err?.message || 'Gagal menyambungkan referensi ke part berikutnya')
    } finally {
      setChainingNext(false)
    }
  }
  let hasConnectedFirstFrame = false
  // Media edges drawn before the Omni/Frame split; omni nodes ignore them.
  let hasMediaEdges = false
  try {
    const edges = getEdges()
    const allIncomingEdges = edges.filter(edge => edge.target === id)
    hasConnectedFirstFrame = allIncomingEdges.some(e =>
      e.targetHandle === 'image-in' ||
      (e.sourceHandle === 'image-out' && e.targetHandle !== 'end-frame-in' && e.targetHandle !== 'reference-in' && e.targetHandle !== 'video-in')
    )
    hasMediaEdges = allIncomingEdges.some(e => e.targetHandle !== 'prompt-in')
  } catch { /* ignore */ }

  // Get current model config
  const currentModel = useMemo(() => getModelById(modelId), [modelId])

  // When the model changes, the conditional handles (image-in, reference-in,
  // video-in, end-frame-in) appear or disappear. React Flow caches handle
  // positions on first measurement — without a manual nudge those caches
  // stay stale until something else re-measures (e.g., a page reload).
  // That's why edges to handles that ONLY exist for the new model were
  // sometimes added to state but not drawn: React Flow had no position
  // for the new handle yet. Tell it to re-measure whenever the handle set
  // shape changes.
  useEffect(() => {
    updateNodeInternals(id)
  }, [
    id,
    updateNodeInternals,
    currentModel?.id,
    currentModel?.inputTypes,
    currentModel?.referenceParam,
    currentModel?.category,
  ])

  useEffect(() => {
    const finishSync = syncGuardRef.current.beginPropSync()
    // Resolve unset fields exactly like the settings panel does, so the node
    // shows and submits the same values the panel displays.
    const effective = resolveGenerationSettings('video', data as Record<string, unknown>)
    setUpscaleMode((data.upscaleMode as 'standard' | 'creative') || 'standard')
    setColormap((data.colormap as string) || 'grayscale')
    setModelId(effective.modelId)
    setDuration(effective.duration)
    setAspectRatio(effective.aspectRatio)
    setResolution(effective.resolution)
    setEnableAudio(effective.enableAudio)
    setDraftMode(effective.draftMode)
    setExtendMode(effective.extendMode)
    setEditMode(effective.editMode)
    setOutputFormat(effective.outputFormat)
    setWatermark(effective.watermark)
    setReturnLastFrame(effective.returnLastFrame)
    setEnableLoop((data.enableLoop as boolean) || false)
    setVoiceIds((data.voiceIds as string) || '')
    setNumVideos((data.numVideos as number) || 1)
    const durableStatus = data.generationStatus === 'failed'
      ? 'failed'
      : data.generationStatus === 'completed'
        ? 'completed'
        : undefined
    setStatus(durableStatus || (data.status as GenerationStatus) || ((data.outputUrl as string | undefined) ? 'completed' : 'idle'))
    setError((data.generationError as string) || (data.error as string) || null)
    setSubmittedAt((data.submittedAt as number) || undefined)
    setOutputUrl(resolveNodeMediaUrl({ outputUrl: data.outputUrl }) || null)
    queueMicrotask(finishSync)
  }, [data.aspectRatio, data.colormap, data.duration, data.enableAudio, data.draftMode, data.extendMode, data.editMode, data.outputFormat, data.watermark, data.returnLastFrame, data.enableLoop, data.error, data.generationError, data.generationStatus, data.modelId, data.numVideos, data.outputUrl, data.resolution, data.status, data.submittedAt, data.upscaleMode, data.voiceIds])

  useEffect(() => {
    if (outputUrl && outputUrl !== announcedOutputRef.current) {
      window.dispatchEvent(new CustomEvent('asset-status-changed'))
    }
    announcedOutputRef.current = outputUrl
  }, [outputUrl])

  const durableGenerationId = (data.lastGenerationId as string | undefined) || (data.generationId as string | undefined) || null

  // Seed initial announced generation on mount: if the node loads with a
  // terminal durable generation already present, mark it announced so we
  // don't replay its toast. If the node loads with an active generation
  // (in-progress/queued) that's a regeneration, do NOT seed it so when the
  // same id later becomes terminal it'll notify exactly once.
  useEffect(() => {
    if (durableGenerationId && isTerminalGenerationStatus(data.generationStatus)) {
      lastAnnouncedGenerationRef.current = durableGenerationId
    }
    // run only on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Emit a terminal toast once per generation id when we observe a terminal
  // state. lastAnnouncedGenerationRef prevents duplicates across re-renders
  // and polling reconciliation.
  useEffect(() => {
    if (!durableGenerationId) return

    const notice = getTerminalGenerationToast({
      mediaKind: 'video',
      generationId: durableGenerationId,
      generationStatus: data.generationStatus,
      error: (data.generationError as string) || (data.error as string) || null,
      isRegeneration: regenerationRef.current,
      lastAnnouncedGenerationId: lastAnnouncedGenerationRef.current,
    })
    if (!notice) return

    lastAnnouncedGenerationRef.current = notice.generationId
    const toastId = `${id}-${notice.generationId}-terminal`
    if (notice.tone === 'success') toast.success(notice.message, { id: toastId })
    else toast.error(notice.message, { id: toastId })
  }, [data.error, data.generationError, data.generationStatus, durableGenerationId, id])

  // Repair durable asset URLs written by pre-fix bundles before rendering.
  // Covers whichever base path (/spite, and later /canvas) was active when
  // the stale URL was persisted.
  useEffect(() => {
    const prefix = typeof data.outputUrl === 'string' && data.outputUrl.startsWith('/spite/api/assets/')
      ? '/spite'
      : typeof data.outputUrl === 'string' && data.outputUrl.startsWith('/canvas/api/assets/')
        ? '/canvas'
        : null
    if (typeof data.outputUrl !== 'string' || !prefix) return
    const repaired = data.outputUrl.slice(prefix.length)
    setOutputUrl(repaired)
    updatePersistedNodeData((currentData) => ({
      ...completeGenerationNode(currentData, repaired),
      generationId: undefined,
    }))
  }, [data.outputUrl, updatePersistedNodeData])

  // Kling v3 references ride the image-to-video endpoint, which requires a
  // first frame. Block generation (with a clear message) when refs are
  // connected but no first frame, so the user gets a helpful error not a
  // confusing fal validation failure.
  // Frame models pin a wired first frame; omni models take every reference
  // (images, videos, audio) through @mentions and have no media handles.
  const isFrameModel = currentModel?.videoTaskMode === 'frame'
  const blockedNoFirstFrame = isFrameModel && !hasConnectedFirstFrame
  const mentionedMedia = useMemo(
    () => isFrameModel ? null : compileMentionsForModel(resolvedPrompt.prompt || '', resolvedPrompt.mentions || [], folders, currentModel),
    [currentModel, folders, isFrameModel, resolvedPrompt.mentions, resolvedPrompt.prompt],
  )
  // Extend and edit both work on a source video @mentioned in the prompt.
  const blockedNoExtendVideo = (extendMode || editMode) && !mentionedMedia?.videoUrls.length

  // Block generation when any @mention in the connected prompt references a
  // missing/empty folder or an asset that has not been generated/uploaded yet.
  const unreadyMentionNames = useMemo(() => {
    if (isFrameModel) return []
    const missing = new Set<string>()
    const folderTag = (name: string) => name.replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase()
    const readyFoldersById = new Map<string, number>()
    const readyFoldersByTag = new Map<string, number>()
    for (const f of folders) {
      const validCount = Array.isArray(f.assets) ? f.assets.filter((a) => Boolean(a?.r2_url)).length : 0
      readyFoldersById.set(f.id, validCount)
      if (f.name) readyFoldersByTag.set(folderTag(f.name), validCount)
    }

    for (const name of mentionedMedia?.missingFolders || []) {
      missing.add(`@${name}`)
    }
    for (const m of resolvedPrompt.mentions || []) {
      const folder = folders.find((f) => f.id === m.folderId)
      if (!folder) {
        if (folders.length > 0) missing.add(`@${m.name}`)
        continue
      }
      const validAssets = (folder.assets || []).filter((a) => Boolean(a?.r2_url))
      const selectedValid = Array.isArray(m.selectedAssetIds) && m.selectedAssetIds.length > 0
        ? validAssets.filter((a) => m.selectedAssetIds.includes(a.id) || (a.workspaceAssetId && m.selectedWorkspaceAssetIds?.includes(a.workspaceAssetId)))
        : validAssets
      if (selectedValid.length === 0) missing.add(`@${m.name}`)
    }

    const rawText = String(resolvedPrompt.prompt || '')
    const tagRe = /(?:^|[\s(])@([A-Za-z0-9][A-Za-z0-9_-]{1,40})/g
    let match: RegExpExecArray | null
    while ((match = tagRe.exec(rawText)) !== null) {
      const token = match[1]
      if (/^(?:Image|Video|Audio|Element)\d*$/i.test(token)) continue
      const norm = token.toLowerCase()
      const structuredMatch = (resolvedPrompt.mentions || []).some((m) => folderTag(m.name) === norm)
      const count = readyFoldersByTag.get(norm)
      if (!structuredMatch && !count) {
        missing.add(`@${token}`)
      }
    }
    return Array.from(missing)
  }, [folders, isFrameModel, mentionedMedia?.missingFolders, resolvedPrompt.mentions, resolvedPrompt.prompt])

  const blockedUnreadyAssets = unreadyMentionNames.length > 0

  // Reset settings when the USER picks a new model. Skip the initial mount
  // so saved settings on a reloaded or duplicated node aren't immediately
  // clobbered by model defaults.
  const prevModelIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (!currentModel) return
    if (prevModelIdRef.current === null) {
      prevModelIdRef.current = currentModel.id
      return
    }
    if (prevModelIdRef.current !== currentModel.id) {
      if (!syncGuardRef.current.allowsPersistence()) {
        prevModelIdRef.current = currentModel.id
        return
      }
      setAspectRatio(currentModel.defaultAspectRatio)
      setDuration(currentModel.defaultDuration || '')
      setResolution(currentModel.defaultResolution || '')
      setEnableAudio(false)
      setEnableLoop(false)
      prevModelIdRef.current = currentModel.id
    }
  }, [currentModel])

  const selectedShotId = data.shotId as string | undefined
  // useNodes() would re-render this component on every sibling node change
  // (prompt keystrokes, generation status updates, etc.). useSceneShots
  // subscribes only to a string signature of shot-relevant fields.
  const shots = useSceneShots(id)

  const handleShotSelect = (shotId: string) => {
    // Empty string from the selector means "unassign from this shot".
    syncGuardRef.current.beginUserEdit()
    patchPersistedNodeData({ shotId: shotId || undefined })
  }

  // Take a shot over exclusively: assign it here and unassign whatever other
  // node in the SAME scene currently holds it (shotId or legacy selectedShotId).
  const handleShotReplace = (shotId: string) => {
    replaceShot(id, shotId)
  }

  const handleNewShot = () => {
    // Always create the NEXT number after the highest existing shot in the
    // scene — so shots monotonically increase (shot 99 → New Shot creates
    // shot 100). Gaps between numbers are intentional and shown as empty
    // placeholders in the timeline.
    syncGuardRef.current.beginUserEdit()
    createNextShot(id)
  }

  // Auto-name: once a generation completes, replace the default
  // "Video Generator #N" label with the first few words of the prompt.
  // User-renamed labels are left alone.
  useEffect(() => {
    if (!outputUrl) return
    const current = (data.label as string) || ''
    if (current && !DEFAULT_VIDEO_LABEL.test(current)) return
    const derived = labelFromPrompt(resolvedPrompt.prompt)
    if (!derived || derived === current) return
    patchSystemNodeData({ label: derived })
  }, [data.label, outputUrl, patchSystemNodeData, resolvedPrompt.prompt])

  const handleRename = () => {
    setLabelDraft((data.label as string) || '')
    setIsRenaming(true)
  }
  const commitRename = () => {
    const next = labelDraft.trim()
    setIsRenaming(false)
    if (!next) return
    syncGuardRef.current.beginUserEdit()
    patchPersistedNodeData({ label: next })
  }

  // Capture a freeze-frame from the rendered video so the scene-shot bar
  // can show a thumbnail (an <img> can't render an mp4). Re-captures when
  // outputUrl changes (new generation); skips when the stored thumbnail
  // already matches the current outputUrl (after reload).
  useEffect(() => {
    if (!outputUrl) return
    if (data.videoThumbnailFor === outputUrl && data.videoThumbnail) return
    let cancelled = false
    captureVideoThumbnail(outputUrl).then(thumb => {
      if (cancelled || !thumb) return
      patchSystemNodeData({ videoThumbnail: thumb, videoThumbnailFor: outputUrl })
    })
    return () => { cancelled = true }
  }, [data.videoThumbnail, data.videoThumbnailFor, outputUrl, patchSystemNodeData])

  // Resume polling only for an active durable job. A failed/completed job can
  // retain a legacy generationId, but must never be rendered as in queue.
  useEffect(() => {
    const pending = data.generationId as string | undefined
    const active = ['queued', 'processing', 'running'].includes(String(data.generationStatus))
    if (pending && active && !generationId) {
      regenerationRef.current = Boolean(outputUrl)
      setProviderModel((data.pendingProviderModel as string) || null)
      setGenerationId(pending)
      setStatus('in_queue')
      // Restore the start-of-generation timestamp (or assume now if the
      // page was refreshed and we don't have it stored). Used by the
      // 10-minute soft timeout below.
      const startedAt = (data.pendingStartedAt as number | undefined) ?? Date.now()
      startTimeRef.current = startedAt
    }
    // run once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Clear the persisted in-flight job marker when the generation resolves.
  const clearPending = useCallback(() => {
    patchSystemNodeData({
      pendingProvider: undefined,
      pendingProviderModel: undefined,
      pendingFalEndpoint: undefined,
      pendingStartedAt: undefined,
    })
  }, [patchSystemNodeData])

  // 10-minute soft timeout. Stops polling and marks the node failed, but
  // does NOT clear generationId — the user can click "Re-check
  // result" to poll again in case fal completed after the timeout
  // window. Resets when the user clicks re-check or triggers a new
  // generation.
  const TIMEOUT_MS = GIVE_UP_AFTER_MS
  const startTimeRef = useRef<number | null>(null)
  // Bumped to force the polling effect to restart on user-initiated re-check.
  const [resumeToken, setResumeToken] = useState(0)

  // Poll for status
  const pollStatus = useCallback(async (reqId: string) => {
    if (stopRef.current) return true
    // Soft timeout check — bail BEFORE the next round-trip so we don't
    // continue hammering fal indefinitely. The generationId stays in node
    // data so the user can manually re-check.
    if (startTimeRef.current && Date.now() - startTimeRef.current > TIMEOUT_MS) {
      setStatus('failed')
      reportError('Still not finished after 45 minutes. The server may still complete it — use \'Re-check\' before generating again, so you don\'t pay twice.', `${id}-${reqId}-terminal`, 'warning')
      return true
    }
    try {
      const statusQuery = createGenerationStatusQuery({
        nodeId: id, generationId: reqId, projectId,
      })
      const response = await fetch(withBasePath(`/api/generate/status?${statusQuery}`))
      const result = await response.json()

      // Cancelled while this request was in flight — drop the result.
      if (stopRef.current) return true

      if (result.error) {
        setStatus('failed')
        reportError(result.error, `${id}-${reqId}-terminal`)
        clearPending()
        return true
      }

      if (result.generationStatus === 'completed') {
        setProgress(undefined)
        // API returns { output: { videos: [...], url: '...' } }
        const videoUrl = result.outputUrl
        if (videoUrl) {
          const completedUrl = withGenerationOutputBasePath(videoUrl)
          setOutputUrl(completedUrl)
          setStatus('completed')
          setGenerationId(null)
          updatePersistedNodeData((currentData) => ({
            ...completeGenerationNode(currentData, completedUrl),
            lastFrameUrl: typeof result.lastFrameUrl === 'string' ? result.lastFrameUrl : null,
            ...(currentData.draftMode ? { lastGenerationId: reqId } : {}),
            generationId: undefined,
          }))
          clearPending()
        } else {
          setStatus('failed')
          reportError('Provider completed without a video URL', `${id}-${reqId}-terminal`)
          clearPending()
        }
        return true
      }

      if (result.generationStatus === 'failed') {
        setStatus('failed')
        reportError(result.error || 'Generation failed', `${id}-${reqId}-terminal`)
        clearPending()
        return true
      }

      if (result.generationStatus === 'processing') {
        setStatus('in_progress')
        if (result.progress !== undefined) {
          setProgress(result.progress)
        }
      } else if (result.generationStatus === 'queued') {
        setStatus('in_queue')
      }

      return false
    } catch (err) {
      console.error('Poll error:', err)
      return false
    }
  }, [clearPending, getEdges, getNodes, id, projectId])

  // Start polling when we have a generationId. resumeToken is included as
  // a dep so a user-initiated re-check (handleRecheck below) restarts the
  // polling loop even though generationId itself didn't change.
  useEffect(() => {
    if (!generationId || !currentModel) return
    stopRef.current = false

    const startedAt = startTimeRef.current ?? Date.now()
    const poll = async () => {
      if (stopRef.current) return
      // Hidden tabs don't poll; the visible tab (or the server) reconciles
      // the result into the shared canvas, and this resumes on focus.
      if (isHiddenDocument()) return
      const shouldStop = await pollStatus(generationId)
      if (!shouldStop && !stopRef.current) {
        pollingRef.current = setTimeout(poll, nextPollDelay(Date.now() - startedAt))
      }
    }
    const resumeWhenVisible = () => {
      if (isHiddenDocument() || stopRef.current) return
      if (pollingRef.current) clearTimeout(pollingRef.current)
      void poll()
    }
    document.addEventListener('visibilitychange', resumeWhenVisible)

    pollingRef.current = setTimeout(poll, FIRST_POLL_DELAY_MS)

    return () => {
      stopRef.current = true
      document.removeEventListener('visibilitychange', resumeWhenVisible)
      if (pollingRef.current) {
        clearTimeout(pollingRef.current)
      }
    }
  }, [generationId, currentModel, pollStatus, resumeToken])

  // User-triggered re-check of a request that timed out (or that the
  // user wants to poll again for any reason). Fires a SINGLE direct
  // status call against fal so the user sees fal's actual answer
  // immediately — without waiting for the 4-second polling cadence.
  // Toast-reports the outcome so it's obvious whether fal genuinely
  // still has the job in queue, finished it, or errored. If the job
  // is still pending, resumeToken is bumped to restart the background
  // polling loop for another 10-minute window.
  const handleRecheck = async () => {
    if (!generationId || !currentModel) return
    const toastId = `recheck-${id}`

    startTimeRef.current = Date.now()
    setError(null)
    setStatus('in_queue')

    toast.loading('Checking the provider for this job…', { id: toastId })

    try {
      const statusQuery = createGenerationStatusQuery({
        nodeId: id, generationId, projectId,
      })
      const response = await fetch(withBasePath(`/api/generate/status?${statusQuery}`))
      const result = await response.json()

      if (result.error) {
        setStatus('failed')
        setError(result.error)
        clearPending()
        toast.error(`Provider: ${result.error}`, { id: toastId })
        return
      }

      if (result.generationStatus === 'completed') {
        const videoUrl = result.outputUrl
        if (!videoUrl) {
          setStatus('failed')
          setError('Provider completed without a video URL')
          clearPending()
          toast.error('Provider completed without a video URL', { id: toastId })
          return
        }
        const completedUrl = withGenerationOutputBasePath(videoUrl)
        setOutputUrl(completedUrl)
        setStatus('completed')
        setGenerationId(null)
        setProgress(undefined)
        updatePersistedNodeData((currentData) => completeGenerationNode(currentData, completedUrl))
        clearPending()
        toast.success('Result is ready — saved to your library.', { id: toastId })
        return
      }

      if (result.generationStatus === 'failed') {
        setStatus('failed')
        setError(result.error || 'Generation failed')
        clearPending()
        toast.error(`Provider: ${result.error || 'Generation failed'}`, { id: toastId })
        return
      }

      // Still IN_QUEUE or IN_PROGRESS — keep polling.
      if (result.generationStatus === 'processing') {
        setStatus('in_progress')
        if (result.progress !== undefined) setProgress(result.progress)
        const pct = typeof result.progress === 'number' ? ` (${Math.round(result.progress * 100)}%)` : ''
        toast.info(`Still generating${pct}. Checking again automatically.`, { id: toastId })
      } else {
        setStatus('in_queue')
        const posLabel = typeof result.position === 'number' ? ` (queue position ${result.position})` : ''
        toast.info(`Still queued${posLabel}. Checking again automatically.`, { id: toastId })
      }
      setResumeToken(t => t + 1)
    } catch (err) {
      console.error('[recheck] error:', err)
      toast.error("Couldn't check the status — check your connection and try again.", { id: toastId })
    }
  }

  const handleGenerate = async () => {
    if (!generationPersistenceGuard.allowed) {
      const message = generationPersistenceGuard.message || 'Prompt is not ready to generate yet.'
      setError(message)
      toast.error(message)
      return
    }
    if (!(await nodeLock.claim())) {
      toast.error(nodeLock.failureMessage())
      return
    }
    const { connected, prompt: compiledPrompt, mentions: promptMentions } = resolveIncomingPrompt(id, getNodes(), getEdges())
    // Early stops: shown in the node and as a toast, since the node's error
    // strip can be covered by its control bar.
    const blockEarly = (message: string) => reportError(message, `${id}-blocked`)
    if (!connected) {
      blockEarly('Connect a Text node first')
      return
    }
    if (!compiledPrompt) {
      blockEarly('Enter text in the connected Text node')
      return
    }
    let connectedImageUrl: string | null = null
    let connectedEndImageUrl: string | null = null
    let connectedReferenceUrls: string[] = []

    // Every media input resolves through the shared helper so no field a node
    // might store its URL under is missed. A cord that resolves to nothing is
    // counted as "dead": it looks attached but would contribute no input, and
    // generating anyway burns a paid call that ignores it.
    let deadMediaEdges = 0
    const urlOfSource = (edge: any) => {
      const sourceNode = nodes.find(n => n.id === edge.source)
      const url = resolveNodeReferenceUrl(sourceNode?.data as Record<string, unknown>)
      if (!url) deadMediaEdges++
      return url
    }

    let nodes: any[] = []
    try {
      const edges = getEdges()
      nodes = getNodes()

      // End frame (its own handle) — matched first so it isn't mistaken for the first frame.
      const incomingEndFrameEdges = edges.filter(
        edge => edge.target === id && edge.targetHandle === 'end-frame-in'
      )

      // Reference images (own handle, multiple allowed).
      const incomingReferenceEdges = edges.filter(
        edge => edge.target === id && edge.targetHandle === 'reference-in'
      )

      // First frame (image-in). The image-out source fallback is for old
      // connections, but must NOT swallow end-frame / reference / video edges.
      const incomingImageEdges = edges.filter(
        edge => edge.target === id && (
          edge.targetHandle === 'image-in' ||
          (edge.sourceHandle === 'image-out' && edge.targetHandle !== 'end-frame-in' && edge.targetHandle !== 'reference-in' && edge.targetHandle !== 'video-in')
        )
      )

      // Get image URL from connected first-frame source node
      if (isFrameModel && incomingImageEdges.length > 0) {
        const url = urlOfSource(incomingImageEdges[0])
        if (url) connectedImageUrl = url
      }

      // Get end-frame URL
      if (isFrameModel && incomingEndFrameEdges.length > 0) {
        const url = urlOfSource(incomingEndFrameEdges[0])
        if (url) connectedEndImageUrl = url
      }

      // Wired references only exist on models with a reference handle.
      connectedReferenceUrls = currentModel?.referenceParam
        ? incomingReferenceEdges.map(e => urlOfSource(e)).filter((u): u is string => !!u)
        : []
    } catch (error) {
      console.error('Error reading connected media:', error)
    }

    // Failsafe: a media cord is attached but its source has nothing yet, so that
    // input would be silently dropped. Refuse rather than burn a paid render.
    if (deadMediaEdges > 0) {
      blockEarly(
        deadMediaEdges === 1
          ? 'A connected node has no image/video yet — generate or upload it first (that input would be ignored).'
          : `${deadMediaEdges} connected nodes have no image/video yet — generate or upload them first (those inputs would be ignored).`,
      )
      return
    }

    if (!currentModel) {
      blockEarly('Please select a model')
      return
    }

    const isReplacement = Boolean(outputUrl)
    regenerationRef.current = isReplacement
    setSubmittedAt(Date.now())
    setStatus('submitting')
    setError(null)
    setProgress(undefined)

    const referenceGroups = connectedReferenceUrls.map((url) => ({ urls: [url] }))
    const compiled = compileMentionsForModel(
      compiledPrompt,
      promptMentions,
      folders,
      currentModel,
      // The server lists a wired first frame as reference image 1 (then wired
      // references, then mentions), so mention numbering starts after both.
      referenceGroups.length + (connectedImageUrl ? 1 : 0),
    )
    referenceGroups.push(...compiled.refGroups)
    // Omni source videos and audio clips come from @mentions, numbered
    // @Video N / @Audio N in mention order.
    const connectedVideoUrls = compiled.videoUrls
    const connectedAudioUrls = compiled.audioUrls

    // A request stopped before submit must say why. The in-node error strip
    // can sit under the node's control bar, so every stop also raises a toast.
    const stopBeforeSubmit = (message: string | null) => {
      if (message) {
        reportError(message, `${id}-blocked`)
      } else {
        toast.info('Generation cancelled — nothing was charged.', { id: `${id}-blocked` })
      }
      setStatus('idle')
      setSubmittedAt(undefined)
    }

    const imageCount = referenceGroups.reduce((total, group) => total + group.urls.length, 0)
    if (imageCount > (currentModel.maxReferenceImages || 0) || connectedVideoUrls.length > (currentModel.maxReferenceVideos || 0) || connectedAudioUrls.length > (currentModel.maxReferenceAudios || 0)) {
      stopBeforeSubmit(`Reference limit: ${currentModel.maxReferenceImages || 0} images, ${currentModel.maxReferenceVideos || 0} videos, ${currentModel.maxReferenceAudios || 0} audio clips.`)
      return
    }

    // Same limit the server enforces; @mentions expand into long reference
    // sentences, so the editor text can look much shorter than this.
    if (compiled.prompt.length > MAX_VIDEO_PROMPT_CHARS) {
      stopBeforeSubmit(`Prompt is too long: ${compiled.prompt.length.toLocaleString()}/${MAX_VIDEO_PROMPT_CHARS.toLocaleString()} characters after @mentions are expanded. Shorten it or mention fewer folders.`)
      return
    }
    if (isFrameModel && !connectedImageUrl) {
      stopBeforeSubmit('Frame mode needs a first frame — wire an image into the blue First frame handle.')
      return
    }
    if ((extendMode || editMode) && connectedVideoUrls.length === 0) {
      stopBeforeSubmit(`${editMode ? 'Edit' : 'Extend'} needs a source video — @mention a folder that contains the video.`)
      return
    }
    // Seedance rejects clips outside its length limits only after the job is
    // queued; read their lengths now and stop before paying.
    if (connectedVideoUrls.length || connectedAudioUrls.length) {
      const playable = (url: string) => resolveNodeMediaUrl({ outputUrl: url }) || url
      const [videoSeconds, audioSeconds] = await Promise.all([
        Promise.all(connectedVideoUrls.map(url => probeMediaDuration(playable(url), 'video'))),
        Promise.all(connectedAudioUrls.map(url => probeMediaDuration(playable(url), 'audio'))),
      ])
      const durationError = referenceDurationError({ model: currentModel, editMode, videoSeconds, audioSeconds })
      if (durationError) {
        stopBeforeSubmit(durationError)
        return
      }
    }

    // Models whose references go to a SEPARATE endpoint (Seedance 2.0's
    // reference-to-video) cannot also take a first/end frame — fal's
    // image-to-video and reference-to-video endpoints are mutually exclusive,
    // neither accepts the other's inputs. The server would silently route to
    // the reference endpoint and DROP the wired frame, which reads as "my first
    // frame got treated as a reference." Catch it here and make the user choose
    // instead of burning a generation on the wrong inputs.
    if (currentModel.referenceModel && (connectedImageUrl || connectedEndImageUrl) && referenceGroups.length > 0) {
      stopBeforeSubmit(
        `${currentModel.name} can't use a first/end frame and reference images at the same time — they're separate modes. ` +
        `Remove the @mention / wired references to keep your exact first frame, or remove the first frame to use the references.`,
      )
      return
    }

    if (compiled.missingFolders.length > 0) {
      // A mentioned folder was deleted: its images are gone, so the provider
      // would get dead references. Say which ones instead of failing later.
      stopBeforeSubmit(`Folder ${compiled.missingFolders.map((name) => `@${name}`).join(', ')} no longer exists. Remove it from the prompt or pick another folder.`)
      return
    }

    try {
      const submitPrompt = compiled.prompt

      // Send RAW settings; the server builds the model-specific payload.
      const body = JSON.stringify({
        kind: 'video',
        model: modelId,
        projectId,
        nodeId: id,
        prompt: submitPrompt,
        promptStateKey: mentionStateKey(compiledPrompt, promptMentions),
        referenceImageUrl: connectedImageUrl,
        endImageUrl: connectedEndImageUrl,
        referenceGroups: referenceGroups.length ? referenceGroups : undefined,
        settings: {
          aspectRatio: extendMode || editMode ? 'adaptive' : aspectRatio,
          duration: editMode ? 'auto' : duration,
          resolution: draftMode ? '480p' : resolution,
          draft: currentModel?.supportsDraft ? draftMode : undefined,
          // The audio toggle was never sent, so it had no effect on output.
          generateAudio: currentModel?.supportsAudio ? enableAudio : undefined,
          omniReferenceTaskType: currentModel?.supportsEdit && editMode ? 'edit' : currentModel?.supportsExtend && extendMode ? 'extend' : undefined,
          videoUrl: connectedVideoUrls[0],
          videoUrls: connectedVideoUrls.length > 1 ? connectedVideoUrls : undefined,
          audioUrls: connectedAudioUrls.length ? connectedAudioUrls : undefined,
          outputFormat: currentModel?.supportsMov && outputFormat === 'mov' ? 'mov' : undefined,
          watermark: currentModel?.supportsWatermark && watermark ? true : undefined,
          returnLastFrame: currentModel?.supportsLastFrame && returnLastFrame ? true : undefined,
        },
      })

      // Each video is a separate fal job. Submit them ONE AT A TIME (never
      // overlapping) — parallel POSTs, even staggered, can overlap in flight and
      // get an "anomalous burst" 403 from the host edge (our API never returns
      // 403 — it uses 429). Serialised enqueue + one retry on a transient 403 /
      // network blip. The jobs still run in parallel on fal afterwards.
      const count = Math.max(1, Math.min(12, numVideos))
      // Extra jobs of a batch are marked so the server accepts them while this
      // node already tracks the first job (it answered 409 for every extra
      // before) and doesn't overwrite this node's tracked job with them.
      const submitOnce = async (batchIndex = 0) => {
        try {
          const res = await fetch(withBasePath('/api/generate/submit'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: batchIndex > 0 ? JSON.stringify({ ...JSON.parse(body), batchExtra: true, batchIndex }) : body,
          })
          const json = await res.json().catch(() => ({}))
          return { ...json, _httpStatus: res.status }
        } catch {
          return { _httpStatus: 0 }
        }
      }
      const results: Array<Awaited<ReturnType<typeof submitOnce>>> = []
      for (let i = 0; i < count; i++) {
        if (i > 0) await new Promise<void>(r => setTimeout(r, 300))
        let r = await submitOnce(i)
        if (!r.generationId && (r._httpStatus === 403 || r._httpStatus === 0)) {
          await new Promise<void>(res => setTimeout(res, 700))
          r = await submitOnce(i) // one retry for a transient edge rejection
        }
        results.push(r)
      }
      const ok = results.filter(r => r.generationId)
      const failedCount = count - ok.length
      if (ok.length === 0) {
        const firstFail = results[0]
        const status = firstFail?._httpStatus
        // ALWAYS prefer the real message. /api/generate/submit forwards fal's
        // status AND its error text verbatim, so a 401/403 here is usually fal
        // (bad key / exhausted balance / model access), not our host.
        const falMsg = typeof firstFail?.error === 'string' ? firstFail.error.slice(0, 300) : ''
        // A 401 has TWO very different sources: our own middleware rejecting an
        // expired session (body is exactly "Unauthorized"), or fal rejecting the
        // key. Tell them apart — blaming the key for a lapsed session sends you
        // debugging the wrong system.
        const sessionExpired = status === 401 && /^unauthorized$/i.test(falMsg.trim())
        const hint =
          sessionExpired ? 'your session expired — reload the page and log in again (your API key is fine)'
          : status === 401 ? 'the provider rejected its key (invalid or rotated FAL_KEY)'
          : status === 403 ? 'the provider refused the request — usually an exhausted balance or billing hold. Check provider billing.'
          : status === 503 ? 'generation disabled (GENERATION_DISABLED env var)'
          : `HTTP ${status || 'error'}`
        const reason = sessionExpired ? hint : falMsg ? `${hint} — ${falMsg}` : hint
        const message = `Failed to submit job — ${reason}`
        setStatus('failed')
        setError(message)
        toast.error(message, { id: `${id}-submission-error` })
        return
      }
      if (failedCount > 0) {
        toast.warning(
          `Only ${ok.length} of ${count} submissions accepted — ${failedCount} rejected (likely rate-limit). You were billed for ${ok.length}.`,
          { duration: 8000 },
        )
      }

      // This node tracks the first job.
      const startedAt = Date.now()
      setGenerationId(ok[0].generationId)
      setStatus(ok[0].generationStatus === 'processing' ? 'in_progress' : 'in_queue')
      startTimeRef.current = startedAt

      // Persist the in-flight job onto the node so polling can resume
      // after a page refresh. Cleared when the generation resolves.
      patchSystemNodeData({
        generationId: ok[0].generationId,
        generationStatus: ok[0].generationStatus,
        status: ok[0].generationStatus === 'processing' ? 'in_progress' : 'in_queue',
        error: null,
        generationError: null,
        submittedAt: startedAt,
        pendingStartedAt: startedAt,
      })

      // Extra jobs become duplicate video nodes (in a grid) that each poll
      // their own request and fill in when done.
      if (ok.length > 1) {
        const extra = ok.slice(1)
        const self = getNodes().find(nd => nd.id === id)
        const baseX = self?.position?.x ?? 0
        const baseY = self?.position?.y ?? 0
        const colGap = 400
        const rowGap = 540
        const cols = 3
        const stamp = Date.now()
        const { shotId, outputUrl: _drop, ...restData } = ((self?.data || {}) as Record<string, unknown>)
        const newNodes = extra.map((res, idx) => {
          const slot = idx + 1
          const col = slot % cols
          const row = Math.floor(slot / cols)
          return {
            id: `${id}-v${stamp}-${idx}`,
            type: 'videoGen',
            position: { x: baseX + col * colGap, y: baseY + row * rowGap },
            data: {
              ...restData,
              generationId: res.generationId,
              generationStatus: res.generationStatus,
              pendingStartedAt: stamp,
            },
          }
        })
        addNodes(newNodes as any)
        // Mirror this node's incoming connections onto each duplicate.
        const incoming = getEdges().filter(e => e.target === id)
        if (incoming.length) {
          const newEdges = newNodes.flatMap((nn, ni) =>
            incoming.map((e, ei) => ({ ...e, id: `${nn.id}-e${ei}-${stamp}-${ni}`, target: nn.id, data: { ...(e.data as Record<string, unknown> | undefined) } }))
          )
          addEdges(newEdges as any)
        }
      }
    } catch (err: any) {
      const message = err.message || 'Failed to submit job'
      setStatus('failed')
      setError(message)
      toast.error(message, { id: `${id}-submission-error` })
    }
  }

  // Cost-aware generate wrapper. Estimates the fal charge for the
  // current model × batch count × duration, surfaces it in the
  // button tooltip, and gates handleGenerate behind a modal confirm
  // dialog when the estimate crosses the safety threshold, so you cannot
  // click through without seeing the amount.
  const costEstimate = useGenerationCredits({
    kind: 'video', modelId: currentModel?.id, count: numVideos, resolution: draftMode ? '480p' : resolution,
    duration, aspectRatio, draft: draftMode, extend: extendMode, edit: editMode,
  })
  const generateTooltip = useMemo(() => {
    if (!generationPersistenceGuard.allowed) return generationPersistenceGuard.message
    if (!resolvedPrompt.connected) return 'Connect a Text node first'
    if (!resolvedPrompt.prompt) return 'Enter text in the connected Text node'
    if (!currentModel) return 'Generate video'
    if (blockedNoFirstFrame) {
      return `${currentModel?.name} needs a first frame — wire an image into the blue First frame handle.`
    }
    if (blockedNoExtendVideo) {
      return `${editMode ? 'Edit' : 'Extend'} needs a source video — @mention a folder that contains the video.`
    }
    if (blockedUnreadyAssets) {
      return `Aset belum siap: ${unreadyMentionNames.join(', ')} — generate atau upload asetnya ke folder dulu.`
    }
    const label = `Generate ${numVideos} video${numVideos === 1 ? '' : 's'}`
    if (!costEstimate.isKnown) return `${label}\n(price not estimated for this model)`
    return `${label}\nCost: up to ~${formatCredits(costEstimate.total)} (${formatCredits(costEstimate.perUnit)} each).\nYou are charged the tokens the provider actually used, never more than this.`
  }, [blockedNoExtendVideo, blockedNoFirstFrame, blockedUnreadyAssets, costEstimate, currentModel, generationPersistenceGuard, modelId, numVideos, resolvedPrompt.connected, resolvedPrompt.prompt, unreadyMentionNames, upscaleMode])
  const requestGenerate = async () => {
    if (blockedUnreadyAssets) {
      toast.error(`Aset referensi belum siap: ${unreadyMentionNames.join(', ')} — generate atau upload dulu.`)
      return
    }
    if (blockedNoExtendVideo || submitInFlightRef.current || (generationId && ['submitting', 'in_queue', 'in_progress'].includes(status))) return
    if (costEstimate.isKnown && costEstimate.total >= CREDIT_CONFIRM_THRESHOLD) {
      const msg =
        `You're about to submit ${numVideos} ${currentModel?.name || 'video'} generation${numVideos === 1 ? '' : 's'} ` +
        `to the provider.\n\n` +
        `Cost: up to ~${formatCredits(costEstimate.total)} (${formatCredits(costEstimate.perUnit)} each).\n\n` +
        `Press OK to confirm and spend this, or Cancel to back out.`
      // Held while the dialog is open so a second click can't queue another.
      submitInFlightRef.current = true
      const confirmed = await confirmDialog({ title: 'Confirm generation cost', description: msg.replace('Press OK to confirm and spend this, or Cancel to back out.', '').trim(), confirmLabel: 'Generate', destructive: true })
      submitInFlightRef.current = false
      if (!confirmed) return
    }
    submitInFlightRef.current = true
    void handleGenerate().finally(() => {
      submitInFlightRef.current = false
    })
  }

  const feedbackState = getGenerationFeedbackState({ status: status === 'cancelled' ? 'idle' : status, hasOutput: Boolean(outputUrl) })
  const isGenerating = status === 'submitting' || status === 'in_queue' || status === 'in_progress'
  const isTaggedToShot = !!selectedShotId
  const feedbackFrameStyle = feedbackState.isRegenerating || feedbackState.isFailedRegeneration ? feedbackState.frameStyle : {}

  // Build options from current model's config
  // Continue from this video's saved last frame in a new Omni shot of the
  // same model: the frame joins the previous prompt's references as one more
  // @mention (see lib/next-shot.ts), so the shot keeps every reference.
  const lastFrameUrl = typeof data.lastFrameUrl === 'string' && data.lastFrameUrl ? data.lastFrameUrl : null
  const nextShotModelId = currentModel?.videoTaskMode === 'frame'
    ? getModelById(currentModel.id.replace(/-frame$/, ''))?.id
    : currentModel?.id
  const [creatingNextShot, setCreatingNextShot] = useState(false)
  const createNextShotFromLastFrame = async () => {
    if (!lastFrameUrl || !nextShotModelId || creatingNextShot) return
    setCreatingNextShot(true)
    try {
      const frame = await createLastFrameMention({
        projectId,
        lastFrameUrl,
        sourceLabel: typeof data.label === 'string' ? data.label : 'shot',
      })
      window.dispatchEvent(new CustomEvent('folders-changed'))
      const nodes = getNodes()
      const self = nodes.find(nd => nd.id === id)
      const promptEdge = getEdges().find(edge => edge.target === id && edge.targetHandle === 'prompt-in')
      const promptData = (promptEdge ? nodes.find(nd => nd.id === promptEdge.source)?.data : undefined) as Record<string, unknown> | undefined
      const prompt = buildNextShotPrompt(
        typeof promptData?.text === 'string' ? promptData.text : '',
        Array.isArray(promptData?.mentions) ? promptData.mentions as NextShotMention[] : [],
        frame,
      )
      const x = self?.position?.x ?? 0
      const y = self?.position?.y ?? 0
      const stamp = Date.now()
      const promptId = `${id}-next-prompt-${stamp}`
      const nextId = `${id}-next-${stamp}`
      const sceneId = (data.sceneId as string | undefined)
      const settings = resolveGenerationSettings('video', { modelId: nextShotModelId })
      addNodes([
        {
          id: promptId, type: 'prompt', position: { x: x + 480, y },
          data: { label: 'Next shot prompt', text: prompt.text, mentions: prompt.mentions, ...(sceneId ? { sceneId } : {}) },
        },
        {
          id: nextId, type: 'videoGen', position: { x: x + 920, y },
          data: {
            label: 'Next shot', modelId: nextShotModelId, aspectRatio: aspectRatio || settings.aspectRatio, resolution, duration,
            enableAudio, returnLastFrame: true, ...(sceneId ? { sceneId } : {}),
          },
        },
      ] as any)
      addEdges([{ id: `${promptId}-${nextId}`, source: promptId, sourceHandle: 'prompt-out', target: nextId, targetHandle: 'prompt-in' }] as any)
      toast.success(`Next shot created — the last frame is @${frame.name.replace(/[^\w]+/g, '-')}. Edit the prompt, then generate.`)
    } catch (err) {
      reportError(err instanceof Error ? err.message : "Couldn't create the next shot")
    } finally {
      setCreatingNextShot(false)
    }
  }

  // A node that already has a result (finished, draft, extend, edit, failed)
  // runs again as "Regenerate" so it's clear the button starts a new run. An
  // output that survived a cancel or reload counts too.
  const hasRun = Boolean(outputUrl) || status === 'completed' || status === 'failed'
  const generateButton = (
    <button
      type="button"
      onClick={requestGenerate}
      disabled={isGenerating || blockedNoFirstFrame || blockedNoExtendVideo || blockedUnreadyAssets || promptState.disabled || !generationPersistenceGuard.allowed}
      className="flex h-8 items-center justify-center gap-1.5 rounded-[11px] bg-[#18181b] px-3 text-white shadow-sm transition-all duration-150 hover:bg-[#27272a] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40"
      title={hasRun ? `Regenerate — ${generateTooltip}` : generateTooltip}
    >
      {hasRun ? <LucideRefresh size={12} strokeWidth={2.2} /> : <LucideSparkles size={12} strokeWidth={2.2} />}
      <span className="text-[11px] font-semibold whitespace-nowrap">
        {hasRun ? 'Regenerate' : 'Generate'}{costEstimate.isKnown ? ` · ${formatCreditsShort(costEstimate.total)}` : ''}
      </span>
    </button>
  )

  const finalizeDraft = async () => {
    const draftGenerationId = (data.lastGenerationId as string | undefined) || durableGenerationId
    if (!draftGenerationId || !draftMode || status !== 'completed') return
    setStatus('submitting')
    setError(null)
    try {
      const response = await fetch(withBasePath('/api/generate/finalize-draft'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, nodeId: id, generationId: draftGenerationId }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || !payload.generation?.id) throw new Error(payload.error || 'Draft finalization failed')
      setGenerationId(payload.generation.id)
      setStatus(payload.generation.status === 'queued' ? 'in_queue' : 'in_progress')
      setSubmittedAt(Date.now())
      patchSystemNodeData({ generationId: payload.generation.id, generationStatus: payload.generation.status, status: payload.generation.status === 'queued' ? 'in_queue' : 'in_progress', draftMode: false, resolution: '1080p', generationError: null, error: null, submittedAt: Date.now() })
    } catch (error) {
      setStatus('failed')
      reportError(error instanceof Error ? error.message : 'Draft finalization failed')
    }
  }

  const modelOptions = VIDEO_MODELS.map(m => ({ value: m.id, label: m.name }))
  const durationOptions = [
    ...(currentModel?.supportsAutoDuration ? [{ value: 'auto', label: 'auto' }] : []),
    ...(currentModel?.durations?.map(d => ({ value: d, label: d })) || []),
  ]
  const resolutionOptions = currentModel?.resolutions?.map(r => ({ value: r, label: r })) || []

  return (
    <div
      className="relative group"
      style={{ width: typeof data.width === 'number' ? data.width : 440 }}
      onClickCapture={(event) => {
        const control = (event.target as HTMLElement).closest<HTMLElement>('[data-generation-setting]')
        if (control) {
          window.dispatchEvent(new CustomEvent('open-generation-settings', { detail: id }))
          window.dispatchEvent(new CustomEvent('open-generation-settings-section', { detail: control.dataset.generationSetting }))
        }
      }}
      onPointerDownCapture={(event) => {
        if (nodeLock.owned) return
        const interactive = (event.target as HTMLElement).closest('button, input, textarea, select, video, a, [data-generation-setting], .nodrag')
        void nodeLock.claim()
        if (interactive) return
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      {/* Run history: latest results under the node, and the Gallery. */}
      <GenerationGallery nodeId={id} data={data as Record<string, unknown>} selected={selected} />
      <GeneratorNodeToolbar
        nodeId={id}
        selected={selected}
        nodeLabel={(data.label as string) || 'Video Generator'}
        assetUrl={outputUrl || undefined}
        assetType="video"
        locked={Boolean(data.locked)}
        onRename={handleRename}
        onViewFullscreen={outputUrl ? () => setLightboxOpen(true) : undefined}
        onAddToFolder={outputUrl ? (type) => { setFolderType(type); setFolderModalOpen(true) } : undefined}
      />

      {outputUrl ? (
        <AddToFolderModal
          open={folderModalOpen}
          onClose={() => setFolderModalOpen(false)}
          folderType={folderType}
          projectId={projectId}
          assetUrl={outputUrl}
          mediaType="video"
          workspaceAssetId={typeof data.workspaceAssetId === 'string' ? data.workspaceAssetId : undefined}
        />
      ) : null}

      <Lightbox
        open={lightboxOpen}
        url={outputUrl}
        type="video"
        onClose={() => setLightboxOpen(false)}
      />

      {/* Shot selector badge */}
      <div className="absolute -top-8 left-0 flex items-center gap-2 z-10">
        <ShotSelector
          selectedShotId={selectedShotId}
          shots={shots}
          onSelect={handleShotSelect}
          onNewShot={handleNewShot}
          onReplace={handleShotReplace}
        />
        {isRenaming ? (
          <input
            autoFocus
            value={labelDraft}
            onChange={e => setLabelDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={e => {
              if (e.key === 'Enter') commitRename()
              else if (e.key === 'Escape') setIsRenaming(false)
            }}
            className="text-[10px] font-mono text-foreground bg-transparent border-b border-accent/60 outline-none min-w-[140px]"
          />
        ) : (
          <span
            onDoubleClick={handleRename}
            className="text-[10px] font-mono text-muted-foreground/60 whitespace-nowrap cursor-text hover:text-foreground transition-colors"
            title="Double-click to rename"
          >
            {(data.label as string) || 'Video Generator #1'}
          </span>
        )}
      </div>

      {/* Handles - dynamic based on model inputTypes */}
      <Handle type="target" id="prompt-in" position={Position.Left} style={{ top: 74, left: -10, opacity: 0, width: 22, height: 22, zIndex: 5 }} />
      <NodePortDot color="#a78bfa" side="left" top={74} label="Prompt input" />

      {/* First frame (sky) - only if model supports image input */}
      {isFrameModel && (
        <>
          <Handle type="target" id="image-in" title="First frame (required) — the video opens on this exact image" position={Position.Left} style={{ top: 122, left: -10, opacity: 0, width: 22, height: 22, zIndex: 5 }} />
          <NodePortDot color="#38bdf8" side="left" top={122} label="First frame" />
          <ConnectedInputs nodeId={id} handleId="image-in" side="left" top={122} label="First frame" />
        </>
      )}

      {/* End frame (amber) - optional last frame for frame models */}
      {isFrameModel && (
        <>
          <Handle type="target" id="end-frame-in" title="End frame" position={Position.Left} style={{ top: 168, left: -10, opacity: 0, width: 22, height: 22, zIndex: 5 }} />
          <NodePortDot color="#fbbf24" side="left" top={168} label="End frame" />
          <ConnectedInputs nodeId={id} handleId="end-frame-in" side="left" top={168} label="End frame" />
        </>
      )}

      {/* Reference images (rose) - models that support subject/style refs. */}
      {currentModel?.referenceParam && (
        <>
          <Handle type="target" id="reference-in" title="Reference image(s)" position={Position.Left} style={{ top: 214, left: -10, opacity: 0, width: 22, height: 22, zIndex: 5 }} />
          <NodePortDot color="#f472b6" side="left" top={214} label="References" />
          <ConnectedInputs nodeId={id} handleId="reference-in" side="left" top={214} label="References" />
        </>
      )}

      {/* Video output - always shown */}
      <Handle type="source" id="video-out" position={Position.Right} style={{ top: 132, right: -10, opacity: 0, width: 22, height: 22, zIndex: 5 }} />
      <NodePortDot color="#4ade80" side="right" top={132} label="Video output" />

      {/* Card content — clean 2-zone Light Studio card */}
      <div
        className={`relative flex flex-col overflow-hidden rounded-[18px] border bg-white p-2.5 shadow-[0_10px_30px_rgba(15,15,20,0.08)] transition-colors duration-150 ${
          selected ? 'border-transparent' : 'border-zinc-200/95 hover:border-zinc-300'
        }`}
        style={{
          border: selected ? 'none' : feedbackFrameStyle.border || undefined,
          boxShadow: feedbackFrameStyle.boxShadow || undefined,
        }}
      >
        <NodeResizer
          isVisible={selected}
          keepAspectRatio
          minWidth={320}
          minHeight={220}
          lineStyle={UNIFIED_RESIZER_LINE_STYLE}
          handleStyle={UNIFIED_RESIZER_HANDLE_STYLE}
          onResizeEnd={(_, params) => patchNodeData(id, { width: params.width, height: params.height })}
        />

        {/* Preview area */}
        <div
          className={`group/media relative flex items-center justify-center overflow-hidden rounded-[12px] ${outputUrl ? 'bg-zinc-950' : 'border border-zinc-200/70 bg-[#f4f4f6]'}`}
          style={{ aspectRatio: String(parseAspectRatio(aspectRatio, currentModel?.defaultAspectRatio || '16:9')) }}
        >
          {outputUrl ? (
            <>
              <MediaQuickActions url={outputUrl} type="video" name={(data.label as string) || 'video'} selected={selected} onExpand={() => setLightboxOpen(true)} />
              <video
                ref={videoRef}
                src={outputUrl}
                poster={typeof data.videoThumbnail === 'string' ? data.videoThumbnail : undefined}
                draggable={false}
                onDragStart={(event) => event.preventDefault()}
                controls
                loop={enableLoop}
                muted={!enableAudio}
                preload="auto"
                controlsList="nofullscreen"
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
                onDoubleClick={(e) => {
                  // The browser's built-in video controls trigger native
                  // fullscreen on dblclick; suppress it so only our lightbox opens.
                  e.preventDefault()
                  e.stopPropagation()
                  setLightboxOpen(true)
                }}
                className="nodrag nopan w-full h-full object-cover cursor-zoom-in"
              />
              {!isPlaying && (
                <button
                  type="button"
                  className="nodrag nopan absolute left-1/2 top-1/2 z-20 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/20 bg-black/75 text-white shadow-lg transition-transform hover:scale-105 hover:bg-black/85"
                  aria-label="Play video"
                  onClick={(event) => {
                    event.stopPropagation()
                    void videoRef.current?.play()
                  }}
                >
                  <Play size={24} weight="fill" className="ml-0.5" />
                </button>
              )}
            </>
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
              {isGenerating ? (
                <>
                  <CircleNotch size={24} className="animate-spin text-accent/60" />
                  <StatusBadge status={status} progress={progress} />
                </>
              ) : (
                <span className="text-[11px] font-mono text-muted-foreground/30">No output yet</span>
              )}
            </div>
          )}
          
          <GenerationFeedbackOverlay state={feedbackState} error={error} onRetry={requestGenerate} />

          {error && !feedbackState.isFailedRegeneration && (
            <div className="absolute bottom-2 left-2 right-2 bg-red-500/20 border border-red-500/30 rounded px-2 py-1">
              <span className="text-[9px] font-mono text-red-400">{error}</span>
            </div>
          )}

          {!outputUrl && !isGenerating && !error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#f4f4f6] text-zinc-400">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-zinc-200 bg-white shadow-xs">
                <LucideClapperboard size={20} strokeWidth={1.6} />
              </div>
              <span className="text-[11px] font-medium text-zinc-500">
                {resolvedPrompt.connected ? 'Ready to generate' : 'Connect a Prompt node'}
              </span>
            </div>
          )}

          {!error && blockedNoExtendVideo && (
            <div className="absolute bottom-2 left-2 right-2 rounded-lg border border-amber-500/30 bg-amber-950/90 px-2.5 py-1.5">
              <span className="text-[10px] font-medium text-amber-200">
                {editMode ? 'Edit' : 'Extend'} membutuhkan video sumber. @mention folder yang berisi video tersebut.
              </span>
            </div>
          )}

          {!error && !isFrameModel && hasMediaEdges && (
            <div className="absolute bottom-2 left-2 right-2 rounded-lg border border-amber-500/30 bg-amber-950/90 px-2.5 py-1.5">
              <span className="text-[10px] font-medium text-amber-200">
                Edge gambar/video/audio diabaikan di mode Omni. Pakai @mention folder, atau ganti ke model · Frame untuk first/last frame.
              </span>
            </div>
          )}

          {!error && blockedNoFirstFrame && (
            <div className="absolute bottom-2 left-2 right-2 rounded-lg border border-amber-500/30 bg-amber-950/90 px-2.5 py-1.5">
              <span className="text-[10px] font-medium text-amber-200">
                Mode Frame butuh first frame. Hubungkan gambar ke handle biru (First frame).
              </span>
            </div>
          )}

          {!error && !blockedNoFirstFrame && blockedUnreadyAssets && (
            <div className="absolute bottom-2 left-2 right-2 rounded-lg border border-amber-500/40 bg-amber-950/95 px-2.5 py-2 shadow-sm">
              <span className="block text-[10.5px] font-medium leading-snug text-amber-100">
                Aset belum siap: <strong>{unreadyMentionNames.slice(0, 3).join(', ')}{unreadyMentionNames.length > 3 ? ` +${unreadyMentionNames.length - 3}` : ''}</strong> — generate atau upload gambar ke folder dulu sebelum render.
              </span>
            </div>
          )}
        </div>

        {/* Clean Integrated Footer — sits below video preview, never covers video */}
        <div className="nodrag nopan mt-2.5 flex flex-col gap-2 px-1 pb-0.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {resolution && (
                <button
                  type="button"
                  data-generation-setting="resolution"
                  className="nodrag nopan rounded-md border border-zinc-200 bg-[#f4f4f6] px-2 py-0.5 text-[10px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-200/70 hover:text-zinc-950"
                  title="Edit resolution"
                >
                  {resolution}
                </button>
              )}
              {aspectRatio && (
                <button
                  type="button"
                  data-generation-setting="aspect"
                  className="nodrag nopan rounded-md border border-zinc-200 bg-[#f4f4f6] px-2 py-0.5 text-[10px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-200/70 hover:text-zinc-950"
                  title="Edit aspect ratio"
                >
                  {aspectRatio}
                </button>
              )}
              {duration && (
                <button
                  type="button"
                  data-generation-setting="duration"
                  className="nodrag nopan rounded-md border border-zinc-200 bg-[#f4f4f6] px-2 py-0.5 text-[10px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-200/70 hover:text-zinc-950"
                  title="Edit duration"
                >
                  {duration}
                </button>
              )}
            </div>

            <span className="flex items-center gap-1.5 text-[10px] text-zinc-500">
              <span className={`h-1.5 w-1.5 rounded-full ${resolvedPrompt.connected ? 'bg-violet-500' : 'bg-zinc-300'}`} />
              <span>{resolvedPrompt.connected ? 'Prompt linked' : 'No prompt'}</span>
            </span>
          </div>

          {modelId === 'kling-2.6' && (
            <div className="pt-0.5">
              <input
                type="text"
                value={voiceIds}
                onChange={e => {
                  syncGuardRef.current.beginUserEdit()
                  setVoiceIds(e.target.value)
                }}
                placeholder="Voice IDs — paste from fal create-voice (max 2, comma-separated)"
                disabled={isGenerating}
                className="nodrag w-full rounded-lg border border-zinc-200 bg-[#f4f4f6] px-2.5 py-1.5 text-[11px] text-zinc-800 placeholder:text-zinc-400 outline-none focus:border-zinc-400 disabled:opacity-50"
              />
              <p className="mt-1 text-[10px] leading-snug text-zinc-500">
                Reference in prompt as {`<<<voice_1>>>`} / {`<<<voice_2>>>`}. Get IDs from fal&apos;s create-voice endpoint.
              </p>
            </div>
          )}

          {/* Controls - Dynamic based on model */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-wrap [&>*:not(.node-model-control)]:hidden">
              {/* Video count counter */}
              <div className="flex items-center gap-0.5 px-1.5 h-6 rounded-md bg-white/5 text-[10px] font-mono text-muted-foreground">
                <button
                  onClick={() => {
                    syncGuardRef.current.beginUserEdit()
                    setNumVideos(n => {
                      const next = Math.max(1, n - 1)
                      patchPersistedNodeData({ numVideos: next })
                      return next
                    })
                  }}
                  disabled={isGenerating || numVideos <= 1}
                  className="w-4 h-4 flex items-center justify-center hover:text-foreground disabled:opacity-30"
                >
                  <Minus size={8} weight="bold" />
                </button>
                <span className="w-6 text-center">x{numVideos}</span>
                <button
                  onClick={() => {
                    syncGuardRef.current.beginUserEdit()
                    setNumVideos(n => {
                      const next = Math.min(12, n + 1)
                      patchPersistedNodeData({ numVideos: next })
                      return next
                    })
                  }}
                  disabled={isGenerating || numVideos >= 12}
                  className="w-4 h-4 flex items-center justify-center hover:text-foreground disabled:opacity-30"
                >
                  <Plus size={8} weight="bold" />
                </button>
              </div>

              {/* Model selector */}
              <div className="node-model-control flex items-center gap-1.5 text-indigo-400">
                <LucideClapperboard size={14} strokeWidth={1.8} />
                <ControlSelect
                  value={currentModel?.name || modelId}
                  options={modelOptions}
                  onChange={(value) => {
                    syncGuardRef.current.beginUserEdit()
                    patchPersistedNodeData(settingsForModelChange('video', value, data as Record<string, unknown>))
                  }}
                  disabled={isGenerating}
                />
              </div>

            {/* Topaz mode toggle — only when the upscaler is selected. */}
            {modelId === 'topaz-video-upscale' && (
              <ControlSelect
                value={upscaleMode === 'creative' ? 'Creative' : 'Standard'}
                options={[
                  { value: 'standard', label: 'Standard' },
                  { value: 'creative', label: 'Creative' },
                ]}
                onChange={(v) => {
                  syncGuardRef.current.beginUserEdit()
                  setUpscaleMode(v as 'standard' | 'creative')
                  patchPersistedNodeData({ upscaleMode: v })
                }}
                disabled={isGenerating}
              />
            )}

            {/* Depth colouring — only for the depth pass. Grayscale IS the raw
                depth data (and the only one a depth-conditioned model can read
                correctly); the colormaps are display-only. */}
            {modelId === 'depth-anything-video' && (
              <ControlSelect
                value={colormap === 'grayscale' ? 'Grayscale (recommended)' : colormap}
                options={[
                  { value: 'grayscale', label: 'Grayscale (recommended)' },
                  { value: 'turbo', label: 'Turbo' },
                  { value: 'inferno', label: 'Inferno' },
                  { value: 'magma', label: 'Magma' },
                  { value: 'viridis', label: 'Viridis' },
                ]}
                onChange={(value) => {
                  syncGuardRef.current.beginUserEdit()
                  setColormap(value)
                  patchPersistedNodeData({ colormap: value })
                }}
                disabled={isGenerating}
              />
            )}

            {currentModel?.category === 'video' && (
              <ControlSelect
                value={aspectRatio}
                section="aspect"
                options={(currentModel.aspectRatios || []).map((ratio) => ({ value: ratio, label: ratio }))}
                onChange={(value) => {
                  syncGuardRef.current.beginUserEdit()
                  setAspectRatio(value)
                  patchPersistedNodeData({ aspectRatio: value })
                }}
                disabled={isGenerating || draftMode || extendMode || editMode}
              />
            )}

            {/* Duration - only if model supports it */}
            {durationOptions.length > 0 && (
              <div className="flex flex-col gap-1 text-xs">
                <span>Duration: {duration || currentModel?.defaultDuration} ({minVideoDurationSeconds(currentModel)}–{maxVideoDurationSeconds(currentModel)}s)</span>
                <input type="range" aria-label="Video duration" min={minVideoDurationSeconds(currentModel)} max={maxVideoDurationSeconds(currentModel)} step={1}
                  value={parseInt(duration, 10) || 5} disabled={isGenerating || editMode || duration === 'auto'}
                  onChange={event => {
                    const value = `${event.target.value}s`
                    syncGuardRef.current.beginUserEdit()
                    setDuration(value)
                    patchPersistedNodeData({ duration: value })
                  }} />
                {currentModel?.supportsAutoDuration && <button type="button" disabled={isGenerating || editMode} aria-pressed={duration === 'auto'} onClick={() => {
                  const value = duration === 'auto' ? '5s' : 'auto'
                  syncGuardRef.current.beginUserEdit()
                  setDuration(value)
                  patchPersistedNodeData({ duration: value })
                }}>Auto duration: {duration === 'auto' ? 'on' : 'off'}</button>}
              </div>
            )}
            
            {currentModel?.supportsDraft && (
              <button
                onClick={() => {
                  syncGuardRef.current.beginUserEdit()
                  const next = !draftMode
                  setDraftMode(next)
                  if (next) {
                    setExtendMode(false)
                    setEditMode(false)
                  }
                  // Keeps the chosen aspect ratio: Draft renders it as picked.
                  patchPersistedNodeData({ draftMode: next, extendMode: next ? false : extendMode, editMode: next ? false : editMode })
                }}
                disabled={isGenerating}
                className={`px-2 h-6 rounded-md text-[10px] font-mono ${draftMode ? 'bg-amber-500/25 text-amber-300' : 'bg-white/5 text-muted-foreground hover:bg-white/10'}`}
                title="Seedance 2.5 Draft: 480p preview, final render uses 1080p"
              >Draft
              </button>
            )}
            {currentModel?.supportsExtend && (
              <button
                onClick={() => {
                  syncGuardRef.current.beginUserEdit()
                  const next = !extendMode
                  setExtendMode(next)
                  if (next) {
                    setDraftMode(false)
                    setEditMode(false)
                  }
                  // The chosen aspect ratio stays: an extend is sent as
                  // adaptive (Seedance requires it), and the ratio applies
                  // again once Extend is switched off.
                  patchPersistedNodeData({ extendMode: next, draftMode: next ? false : draftMode, editMode: next ? false : editMode })
                }}
                disabled={isGenerating}
                className={`px-2 h-6 rounded-md text-[10px] font-mono ${extendMode ? 'bg-emerald-500/25 text-emerald-300' : 'bg-white/5 text-muted-foreground hover:bg-white/10'}`}
                title="Extend a connected source video with Seedance 2.5"
              >Extend
              </button>
            )}
            {currentModel?.supportsEdit && (
              <button
                onClick={() => {
                  syncGuardRef.current.beginUserEdit()
                  const next = !editMode
                  setEditMode(next)
                  if (next) {
                    setDraftMode(false)
                    setExtendMode(false)
                    setAspectRatio('adaptive')
                    setDuration('auto')
                  }
                  patchPersistedNodeData({ editMode: next, draftMode: next ? false : draftMode, extendMode: next ? false : extendMode, ...(next ? { aspectRatio: 'adaptive', duration: 'auto' } : {}) })
                }}
                disabled={isGenerating}
                className={`px-2 h-6 rounded-md text-[10px] font-mono ${editMode ? 'bg-sky-500/25 text-sky-300' : 'bg-white/5 text-muted-foreground hover:bg-white/10'}`}
                title="Edit a connected 4–30s source video with Seedance 2.5 (add / remove / replace …). Keeps its ratio and length."
              >Edit
              </button>
            )}

            {/* Resolution - only if model supports it */}
            {resolutionOptions.length > 0 && (
              <ControlSelect 
                value={resolution || currentModel?.defaultResolution || ''} 
                section="resolution"
                options={resolutionOptions}
                onChange={(value) => {
                  syncGuardRef.current.beginUserEdit()
                  setResolution(value)
                  patchPersistedNodeData({ resolution: value })
                }}
                disabled={isGenerating}
              />
            )}
            
            {/* Loop toggle - only if model supports loop */}
            {currentModel?.supportsLoop && (
              <button
                onClick={() => {
                  syncGuardRef.current.beginUserEdit()
                  setEnableLoop(l => {
                    const next = !l
                    patchPersistedNodeData({ enableLoop: next })
                    return next
                  })
                }}
                disabled={isGenerating}
                className={`flex items-center justify-center w-6 h-6 rounded-md transition-colors disabled:opacity-50 ${
                  enableLoop ? 'bg-accent/20 text-accent' : 'bg-white/5 hover:bg-white/10 text-muted-foreground'
                }`}
                title="Generate looping video"
              >
                <ArrowsClockwise size={11} weight={enableLoop ? 'fill' : 'thin'} />
              </button>
            )}
          </div>
          
          {/* Submitted durable jobs cannot be safely cancelled locally; keep
              their node state aligned with the provider until completion. */}
          {isGenerating ? null : status === 'completed' && draftMode && durableGenerationId ? (
            <div className="flex items-center gap-1.5">
              {generateButton}
              {/* Same size as the Generate button — the old 9px pill was
                  easy to miss, so finished drafts looked like they had no
                  way to render the final video. */}
              <button
                type="button"
                onClick={finalizeDraft}
                className="flex h-8 items-center justify-center gap-1 rounded-[11px] bg-amber-400 px-3 text-zinc-950 shadow-sm transition-colors hover:bg-amber-300"
                title="Render this Draft at 1080p"
              >
                <Sparkle size={12} weight="fill" />
                <span className="ml-1 text-[11px] font-bold">Render 1080p</span>
              </button>
            </div>
          ) : status === 'completed' && lastFrameUrl && nextShotModelId && !draftMode ? (
            <div className="flex items-center gap-1.5">
              {outputUrl && downstreamPromptNode ? (
                <button
                  type="button"
                  onClick={() => { void handleChainToNextPart() }}
                  disabled={chainingNext}
                  className="flex h-8 items-center justify-center rounded-[11px] bg-emerald-400 px-2.5 text-zinc-950 shadow-sm transition-colors hover:bg-emerald-300 disabled:cursor-wait disabled:opacity-60"
                  title="Lock voice & camera vibe into the next Prompt part below using this rendered video"
                >
                  {chainingNext ? <CircleNotch size={12} weight="bold" className="animate-spin" /> : <Sparkle size={12} weight="fill" />}
                  <span className="ml-1 text-[11px] font-bold">Chain → Next</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => { void createNextShotFromLastFrame() }}
                disabled={creatingNextShot}
                className="flex h-8 items-center justify-center rounded-[11px] bg-sky-400 px-3 text-zinc-950 shadow-sm transition-colors hover:bg-sky-300 disabled:cursor-wait disabled:opacity-60"
                title="Start a new shot from this video's last frame, keeping the same references"
              >
                {creatingNextShot ? <CircleNotch size={12} weight="bold" className="animate-spin" /> : <Plus size={12} weight="bold" />}
                <span className="ml-1 text-[11px] font-bold">Next shot</span>
              </button>
              {generateButton}
            </div>
          ) : status === 'completed' && outputUrl && downstreamPromptNode && !draftMode ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => { void handleChainToNextPart() }}
                disabled={chainingNext}
                className="flex h-8 items-center justify-center rounded-[11px] bg-emerald-400 px-2.5 text-zinc-950 shadow-sm transition-colors hover:bg-emerald-300 disabled:cursor-wait disabled:opacity-60"
                title="Lock voice & camera vibe into the next Prompt part below using this rendered video"
              >
                {chainingNext ? <CircleNotch size={12} weight="bold" className="animate-spin" /> : <Sparkle size={12} weight="fill" />}
                <span className="ml-1 text-[11px] font-bold">Chain → Next</span>
              </button>
              {generateButton}
            </div>
          ) : status === 'failed' && generationId ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleRecheck}
                className="px-2 h-6 rounded-full bg-amber-500/20 hover:bg-amber-500 text-amber-300 hover:text-white flex items-center justify-center transition-colors text-[9px] font-mono"
                title="Check the durable generation result again."
              >
                Re-check
              </button>
              {generateButton}
            </div>
          ) : generateButton}
          </div>
        </div>
      </div>

    </div>
  )
}

export const VideoNode = memo(VideoNodeImpl)
VideoNode.displayName = 'VideoNode'
