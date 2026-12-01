'use client'

import { withBasePath } from '@/lib/base-path'
import { workspaceAssetIdFromUrl } from '@/lib/byteplus-trust'
import { uploadedMediaLabel } from '@/lib/canvas-media-label'
import {
  createInvocationTimeRuntimeControls,
  getCanvasRuntimeCapabilities,
  shouldWarnBeforeCanvasUnload,
  type CanvasRuntimeControls,
} from '@/lib/canvas-runtime-ui'
import { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import { toast } from 'sonner'
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlowProvider,
  useReactFlow,
  useUpdateNodeInternals,
  useViewport,
  SelectionMode,
  PanOnScrollMode,
  type NodeTypes,
  type EdgeTypes,
  type Connection,
  type Node,
  type Edge,
  type NodeChange,
  type EdgeChange,
  type XYPosition,
} from '@xyflow/react'
import { bufferDragChanges, createDragBufferState } from '@/lib/drag-position-buffer'
import { createMeasurementCache, recordMeasurements, withMeasurements, type Measured } from '@/lib/node-measurements'
import { ScissorsEdge } from './edges/scissors-edge'
import { withNodeErrorBoundary } from './node-error-boundary'
import {
  getConnectorAnimation,
  CONNECTOR_ANIMATION_EVENT,
  type ConnectorAnimation,
} from '@/lib/connector-animation'
import '@xyflow/react/dist/style.css'
import { useRealtimeCanvas } from '@/hooks/use-realtime-canvas'
import {
  createLocalPresenceSnapshot,
  createPresenceController,
  getOrCreateDeviceHint,
  getOrCreateParticipantHint,
  createPresenceSnapshotSync,
  projectRemotePresence,
  type RemotePresencePeer,
} from '@/lib/realtime/presence'
import {
  filterSelectedNodeIdsToVisible,
  reconcileSelectedNodeIds,
} from '@/lib/canvas-selection'
import { CanvasToolbar } from './canvas-toolbar'
import { nodeHasNoMedia } from '@/lib/node-media'
import { OnboardingTour } from '@/components/onboarding/use-onboarding-tour'
import { JobsPanel } from './jobs-panel'
import { CommentNode } from './nodes/comment-node'
import { StickyNoteNode } from './nodes/sticky-note-node'
import { TextLabelNode } from './nodes/text-label-node'
import { GroupFrameNode } from './nodes/group-frame-node'
import { TableNode } from './nodes/table-node'
import { DrawingNode, ERASER_ATTRIBUTE } from './nodes/drawing-node'
import { PenOverlay } from './pen-overlay'
import { CanvasLoadingScreen } from './canvas-loading-screen'
import { GenerationGalleryHost } from './generation-gallery'
import { PEN_COLORS, PEN_WIDTHS } from '@/lib/drawing-path'
import { createTableData } from '@/lib/table-data'
import { GROUP_TYPE, isLockedByGroup, parentsFirst, planDrop, remapParents, withGroupMembers, type GroupableNode } from '@/lib/canvas-groups'
import { ChatPanel } from './chat-panel'
import { CursorChatInput } from './cursor-chat-input'
import { useCanvasChat } from '@/hooks/use-canvas-chat'
import { useCurrentUser } from '@/hooks/use-current-user'
import { LeftToolbar, type Asset } from './left-toolbar'
import { BottomBar, type CanvasTool } from './bottom-bar'
import { GenerationSettingsPanel } from './generation-settings-panel'
import { SceneTimeline, type Shot } from './scene-timeline'
import { ImageSquare, FilmSlate } from '@phosphor-icons/react'
import { Map as MapIcon, X as CloseIcon, Eraser as EraserIcon, Pencil as PencilIcon } from 'lucide-react'
import { AddNodeMenu } from './add-node-menu'
import { ImageNode } from './nodes/image-node'
import { VideoNode } from './nodes/video-node'
import { PromptNode } from './nodes/prompt-node'
import { ReferenceNode } from './nodes/reference-node'
import { CompressNode } from './nodes/compress-node'
import { RealtimePresenceOverlay } from './realtime-presence'
import { CanvasCollaborationProvider, deleteNodesWithGroups, groupNodesWithCommands, ungroupNodesWithCommands } from './canvas-collaboration'
import { useCanvasCollaboration } from './canvas-collaboration'
import { resolveFollowTarget } from '@/lib/canvas-node-interactions'
import { computeTidyBoardLayout } from '@/lib/canvas-auto-layout'
import { selectLegacyNoteDeletionIds } from '@/lib/legacy-notes'
import { uploadMediaFile } from '@/lib/upload-media'
import { setLocalUploadPreview } from '@/lib/local-upload-previews'

// Each node gets its own error boundary so one bad node can't take the whole
// canvas down with it.
const NODE_TYPES: NodeTypes = {
  imageGen: withNodeErrorBoundary(ImageNode),
  videoGen: withNodeErrorBoundary(VideoNode),
  prompt: withNodeErrorBoundary(PromptNode),
  reference: withNodeErrorBoundary(ReferenceNode),
  compress: withNodeErrorBoundary(CompressNode),
  comment: withNodeErrorBoundary(CommentNode),
  stickyNote: withNodeErrorBoundary(StickyNoteNode),
  textLabel: withNodeErrorBoundary(TextLabelNode),
  [GROUP_TYPE]: withNodeErrorBoundary(GroupFrameNode),
  tableNode: withNodeErrorBoundary(TableNode),
  drawing: withNodeErrorBoundary(DrawingNode),
}

// Tools that place a board object where the canvas is clicked.
const PLACEMENT_TOOLS: Partial<Record<CanvasTool, { type: string; label: string; offset: { x: number; y: number }; data?: () => Record<string, unknown> }>> = {
  comment: { type: 'comment', label: 'Comment', offset: { x: 18, y: 34 }, data: () => ({ resolved: false }) },
  note: { type: 'stickyNote', label: 'Sticky note', offset: { x: 0, y: 0 }, data: () => ({ color: 'yellow' }) },
  text: { type: 'textLabel', label: 'Text', offset: { x: 4, y: 14 }, data: () => ({ size: 'm' }) },
  // Fresh row/column ids for every table.
  table: { type: 'tableNode', label: 'Table', offset: { x: 0, y: 0 }, data: () => createTableData() },
}

const EDGE_TYPES: EdgeTypes = {
  scissors: ScissorsEdge,
}

// Stable style reference for every cord. Inlining `{ stroke: ... }` in the
// edge map gave each edge a new style object on every recompute, which defeats
// React Flow's edge memoization and re-renders all edges. One shared object
// keeps the identity stable.
const EDGE_STYLE = { stroke: '#aec3d2' } as const
const DEFAULT_EDGE_OPTIONS = {
  type: 'scissors',
  style: EDGE_STYLE,
  animated: false,
} as const
const PRO_OPTIONS = { hideAttribution: true } as const
const MIN_CANVAS_ZOOM = 0.3
const MAX_CANVAS_ZOOM = 4
const MINIMAP_STYLE = {
  background: 'rgba(255,255,255,0.96)',
  border: '1px solid #e4e4e7',
  borderRadius: 12,
  boxShadow: '0 6px 20px rgba(15,15,20,0.08)',
  width: 160,
  height: 100,
} as const
const PAN_ON_DRAG_BUTTONS: number[] = [1, 2]

// Restores AND persists the viewport (pan + zoom) per-project via localStorage,
// so a project reopens exactly where you left it. Lives in its own leaf so that
// subscribing to viewport changes re-renders ONLY this component each pan/zoom
// frame — not the entire canvas workspace.
//
// Restore happens on mount (and on project switch), BEFORE the canvas data
// finishes loading. This is the important bit: the old code restored only after
// the async canvas fetch, so on a big canvas (slow load) the throttled save
// below fired first and wrote the default {0,0,1} over the real saved viewport,
// and you always landed back at the origin. Restoring up front — and refusing
// to save until it's done — closes that race.
function ViewportPersistor({ projectId }: { projectId: string | undefined }) {
  const { setViewport } = useReactFlow()
  const viewport = useViewport()
  const readyRef = useRef(false)

  useEffect(() => {
    readyRef.current = false
    if (!projectId) return
    try {
      const raw = localStorage.getItem(`frame-viewport-${projectId}`)
      if (raw) {
        const vp = JSON.parse(raw)
        if (typeof vp?.x === 'number' && typeof vp?.y === 'number' && typeof vp?.zoom === 'number') {
          setViewport({
            x: vp.x,
            y: vp.y,
            zoom: Math.max(MIN_CANVAS_ZOOM, Math.min(MAX_CANVAS_ZOOM, vp.zoom)),
          })
        }
      }
    } catch {}
    // Saves are allowed only after the restore has been applied, so the initial
    // default viewport can never be written back over the saved one.
    readyRef.current = true
  }, [projectId, setViewport])

  useEffect(() => {
    if (!projectId || !readyRef.current) return
    const t = setTimeout(() => {
      try {
        localStorage.setItem(
          `frame-viewport-${projectId}`,
          JSON.stringify({ x: viewport.x, y: viewport.y, zoom: viewport.zoom }),
        )
      } catch {}
    }, 400)
    return () => clearTimeout(t)
  }, [projectId, viewport.x, viewport.y, viewport.zoom])

  return null
}

let nodeCount = 1
function makeId() { return `node-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` }

let assetCount = 1
function makeAssetId() { return `asset-${assetCount++}` }

// Connection type validation rules
const CONNECTION_RULES: Record<string, string[]> = {
  'prompt-out': ['prompt-in'], // shared text-input handle on Prompt, Image, and Video nodes
  'image-out': ['image-in', 'end-frame-in', 'reference-in'],
  'video-out': ['video-in'],
  // Seedance omni nodes take audio through @mentions; no node renders
  // audio-in today, so this only keeps older saved edges valid.
  'audio-out': ['audio-in'],
}

// Human-readable names for handles
const HANDLE_NAMES: Record<string, string> = {
  'prompt-out': 'Text output',
  'prompt-in': 'Text input',
  'image-out': 'Image output',
  'image-in': 'First frame / image input',
  'end-frame-in': 'End frame',
  'reference-in': 'Reference image',
  'video-out': 'Video output',
  'video-in': 'Video input',
  'audio-out': 'Audio output',
  'audio-in': 'Reference audio',
}

// Validate connection rules
function isValidConnection(connection: Connection | Edge): boolean {
  const { sourceHandle, targetHandle } = connection
  if (!sourceHandle || !targetHandle) return false
  const allowedTargets = CONNECTION_RULES[sourceHandle]
  return allowedTargets?.includes(targetHandle) ?? false
}

// Get rejection reason for invalid connections
function getConnectionError(sourceHandle: string | null, targetHandle: string | null): string {
  if (!sourceHandle || !targetHandle) return 'Invalid connection'
  const sourceName = HANDLE_NAMES[sourceHandle] || sourceHandle
  const targetName = HANDLE_NAMES[targetHandle] || targetHandle
  return `Cannot connect ${sourceName} to ${targetName}`
}

function makeNode(
  type: string,
  position: { x: number; y: number },
  label?: string,
  sceneId?: string,
  initialData?: Record<string, any>,
) {
  const count = nodeCount++
  const labels: Record<string, string> = {
    imageGen: `Image Generator #${count}`,
    videoGen: `Video Generator #${count}`,
    prompt: `Prompt #${count}`,
    reference: `Reference Asset #${count}`,
    compress: `Compress #${count}`,
  }
  return {
    id: makeId(),
    type,
    position,
    data: {
      label: label || labels[type] || type,
      sceneId: sceneId || 'scene-1',
      thumbnail: undefined as string | undefined,
      isUploading: false,
      uploadError: false,
      // Spread initialData last so callers (e.g. menu presets) can
      // override fields like `modelId` without us clobbering them.
      ...(initialData || {}),
    } as Record<string, any>,
  }
}

const INITIAL_ASSETS: Asset[] = []

// Clipboard buffer — lives outside component so it persists across re-renders
let clipboardNodes: Node[] = []

function LegacyNoteCleanup() {
  const { allNodes, deleteNodes } = useCanvasCollaboration()
  const scheduledRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const nextIds = selectLegacyNoteDeletionIds(allNodes as any, scheduledRef.current)
    if (nextIds.length > 0) {
      // Batch delete through the authoritative collaborative command
      deleteNodes(nextIds)
    }
  }, [allNodes, deleteNodes])
  return null
}

function CanvasInner({ projectId }: { projectId: string }) {
  const realtime = useRealtimeCanvas(projectId)
  const persistenceStatus = realtime.persistenceStatus
  const { allowDocumentMutation } = getCanvasRuntimeCapabilities(persistenceStatus)
  const readOnly = !allowDocumentMutation
  const runtimeStatusRef = useRef(persistenceStatus)

  useEffect(() => {
    if (!shouldWarnBeforeCanvasUnload(persistenceStatus)) return
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => window.removeEventListener('beforeunload', warnBeforeUnload)
  }, [persistenceStatus])
  runtimeStatusRef.current = persistenceStatus
  const runtimeControlsRef = useRef<CanvasRuntimeControls>({
    commands: realtime.commands,
    undo: realtime.undo,
    redo: realtime.redo,
  })
  runtimeControlsRef.current = {
    commands: realtime.commands,
    undo: realtime.undo,
    redo: realtime.redo,
  }
  const guardedRuntimeControls = useMemo(
    () => createInvocationTimeRuntimeControls(runtimeControlsRef, runtimeStatusRef),
    [],
  )
  const {
    nodes,
    edges,
    allNodes,
    projectName,
    scenes,
    activeSceneId,
    peers: realtimePeers,
    awareness,
  } = realtime
  const { commands, undo, redo } = guardedRuntimeControls
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([])
  const [settingsNodeId, setSettingsNodeId] = useState<string | null>(null)
  useEffect(() => {
    const openSettings = (event: Event) => setSettingsNodeId((event as CustomEvent<string>).detail)
    window.addEventListener('open-generation-settings', openSettings)
    return () => window.removeEventListener('open-generation-settings', openSettings)
  }, [])
  const presenceControllerRef = useRef<ReturnType<typeof createPresenceController> | null>(null)
  const [localDeviceId] = useState(() => (typeof window === 'undefined' ? '' : getOrCreateDeviceHint()))
  const [localParticipantId] = useState(() => (typeof window === 'undefined' ? '' : getOrCreateParticipantHint()))
  const selectedSceneNodeIdsRef = useRef<string[]>([])
  const lockedNodeIdsRef = useRef<Set<string>>(new Set())
  const [presenceNow, setPresenceNow] = useState(() => Date.now())
  // Connector-animation preference (Settings → Performance). Read on mount and
  // kept live via the broadcast event so toggling it reflects without reload.
  const [connectorAnim, setConnectorAnim] = useState<ConnectorAnimation>('auto')
  useEffect(() => {
    setConnectorAnim(getConnectorAnimation())
    const onChange = (e: Event) =>
      setConnectorAnim((e as CustomEvent<ConnectorAnimation>).detail)
    window.addEventListener(CONNECTOR_ANIMATION_EVENT, onChange)
    return () => window.removeEventListener(CONNECTOR_ANIMATION_EVENT, onChange)
  }, [])
  // React Flow's separate hook for forcing a node's handle re-measurement.
  // Declared here near the top because onConnect (below) depends on it.
  const updateNodeInternals = useUpdateNodeInternals()

  // Asset management
  const [assets, setAssets] = useState<Asset[]>(INITIAL_ASSETS)

  // History panel state (for generations)
  const [showHistory, setShowHistory] = useState(false)
  // Right-side jobs panel: open/close state lives here so the panel
  // survives canvas re-renders and stays open while the user pans/zooms.
  const [jobsPanelOpen, setJobsPanelOpen] = useState(false)
  // Project chat shares the right-side slot with the Jobs panel.
  const [chatOpen, setChatOpen] = useState(false)
  const currentUser = useCurrentUser()
  const chat = useCanvasChat({ doc: realtime.doc, projectId, user: currentUser, open: chatOpen })
  // Count of jobs currently running on this canvas — used to show a
  // small accent dot on the toolbar's Jobs button so the user knows
  // something is in flight even when the panel is closed.
  const activeJobCount = useMemo(
    () =>
      allNodes.filter(n => {
        if (n.type !== 'imageGen' && n.type !== 'videoGen') return false
        const s = (n.data as any)?.status as string | undefined
        return s === 'submitting' || s === 'in_queue' || s === 'in_progress'
      }).length,
    [allNodes],
  )

  // Active tool state
  const [activeTool, setActiveTool] = useState<CanvasTool>('select')
  // Resolved comment pins stay out of the way unless asked for.
  const [showResolvedComments, setShowResolvedComments] = useState(false)
  // Pen color and width, remembered per browser.
  const [pen, setPen] = useState<{ color: string; width: number }>(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem('spite:pen') || 'null') as { color?: unknown; width?: unknown } | null
      return {
        color: typeof saved?.color === 'string' && (PEN_COLORS as readonly string[]).includes(saved.color) ? saved.color : PEN_COLORS[0],
        width: typeof saved?.width === 'number' && (PEN_WIDTHS as readonly number[]).includes(saved.width) ? saved.width : PEN_WIDTHS[1],
      }
    } catch {
      return { color: PEN_COLORS[0], width: PEN_WIDTHS[1] }
    }
  })
  const choosePen = (next: Partial<{ color: string; width: number }>) => setPen((current) => {
    const value = { ...current, ...next }
    try { window.localStorage.setItem('spite:pen', JSON.stringify(value)) } catch { /* storage blocked */ }
    return value
  })

  useEffect(() => {
    const timer = window.setInterval(() => {
      setPresenceNow(Date.now())
    }, 1_000)

    return () => {
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    if (!awareness) {
      presenceControllerRef.current?.destroy()
      presenceControllerRef.current = null
      return
    }

    const controller = createPresenceController({
      awareness,
      participantId: getOrCreateParticipantHint(),
      deviceId: localDeviceId,
    })

    const syncPresenceSnapshot = createPresenceSnapshotSync({
      awareness,
      controller,
      getSnapshot: () => createLocalPresenceSnapshot(
        selectedSceneNodeIdsRef.current,
        document.activeElement,
      ),
    })

    presenceControllerRef.current = controller
    controller.publishScene(activeSceneId)
    awareness.on?.('change', syncPresenceSnapshot)
    awareness.on?.('update', syncPresenceSnapshot)
    syncPresenceSnapshot()

    return () => {
      awareness.off?.('change', syncPresenceSnapshot)
      awareness.off?.('update', syncPresenceSnapshot)
      controller.publishCursor(null)
      controller.publishEditing(null)
      controller.publishSelection([])
      controller.stopDragLock()
      controller.destroy()
      if (presenceControllerRef.current === controller) {
        presenceControllerRef.current = null
      }
    }
  }, [awareness])

  useEffect(() => {
    presenceControllerRef.current?.publishScene(activeSceneId)
  }, [activeSceneId])

  useEffect(() => {
    let cancelled = false
    const loadData = async () => {
      try {
        const assetsResponse = await fetch(withBasePath(`/api/projects/${projectId}/assets`))
        if (assetsResponse.ok && !cancelled) {
          const loadedAssets = await assetsResponse.json()
          setAssets(loadedAssets)
        }
      } catch (error) {
        if (!cancelled) {
          console.error('Error loading data:', error)
          toast.error("Couldn't load this project's assets — refresh to try again.", { id: 'canvas-load-assets' })
        }
      }
    }
    // Asset library is not needed to paint the graph. Defer it so the initial
    // Canvas snapshot and node handles become interactive first.
    const idleApi = window as unknown as {
      requestIdleCallback?: (callback: () => void) => number
      cancelIdleCallback?: (id: number) => void
    }
    const canUseIdle = typeof idleApi.requestIdleCallback === 'function'
    const handle = canUseIdle
      ? idleApi.requestIdleCallback!(loadData)
      : window.setTimeout(loadData, 120)
    return () => {
      cancelled = true
      if (canUseIdle && typeof idleApi.cancelIdleCallback === 'function') {
        idleApi.cancelIdleCallback(handle as number)
      } else {
        window.clearTimeout(handle as number)
      }
    }
  }, [projectId])

  useEffect(() => {
    const visibleIds = new Set(nodes.map((node) => node.id))
    setSelectedNodeIds((previous) => filterSelectedNodeIdsToVisible(previous, visibleIds))
  }, [nodes])

  const dragBufferRef = useRef(createDragBufferState())
  const measuredSizesRef = useRef(new Map<string, Measured>())
  const measuredNodeCacheRef = useRef(createMeasurementCache())
  const [dragOverlay, setDragOverlay] = useState<ReadonlyMap<string, XYPosition>>(() => new Map())
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    // Sizes React Flow measured, restored onto nodes rebuilt from the
    // document (see lib/node-measurements.ts).
    recordMeasurements(measuredSizesRef.current, changes)
    const selectChanges = changes.filter((change) => change.type === 'select')
    if (selectChanges.length > 0) {
      const visibleNodeIds = new Set(nodes.map((node) => node.id))
      setSelectedNodeIds((previous) =>
        reconcileSelectedNodeIds(previous, selectChanges, visibleNodeIds),
      )
    }

    const nonSelectChanges = changes.filter((change) => change.type !== 'select')
    if (!allowDocumentMutation || nonSelectChanges.length === 0) {
      return
    }

    const { durable, overlayChanged } = bufferDragChanges(dragBufferRef.current, nonSelectChanges, Date.now())
    if (overlayChanged) setDragOverlay(new Map(dragBufferRef.current.overlay))
    if (durable.length > 0) commands.applyNodeChanges(durable)
  }, [allowDocumentMutation, commands, nodes])

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    const durableChanges = changes.filter((change) => change.type !== 'select')
    if (!allowDocumentMutation || durableChanges.length === 0) {
      return
    }

    commands.applyEdgeChanges(durableChanges)
  }, [allowDocumentMutation, commands])

  const handleProjectNameChange = (newName: string) => {
    if (allowDocumentMutation) {
      commands.setProjectName(newName)
    }
  }

  // Derive shots from nodes that have a shotId assigned (tagged to a shot)
  const scenesWithShots = useMemo(() => {
    return scenes.map(scene => {
      const sceneNodes = (allNodes as Node[]).filter(n => n.data.sceneId === scene.id)
      // Build a map of shot number -> node for tagged nodes. Falls back to
      // the legacy `selectedShotId` field that older reference-node code
      // wrote (before we standardised on `shotId`). Once a user re-touches
      // an old reference-node assignment, the new code clears the legacy
      // field so the two can't drift.
      const taggedNodes = sceneNodes.filter(n => n.data.shotId || n.data.selectedShotId)
      const shotMap = new Map<number, Node>()
      for (const n of taggedNodes) {
        const sid = (n.data.shotId || n.data.selectedShotId) as string
        const match = String(sid).match(/(\d+)$/)
        if (match) shotMap.set(parseInt(match[1]), n)
      }
      // Fill every slot from 1 to max with either a real shot or a placeholder
      const maxShot = shotMap.size > 0 ? Math.max(...shotMap.keys()) : 0
      const shots: Shot[] = []
      for (let i = 1; i <= maxShot; i++) {
        const n = shotMap.get(i)
        if (n) {
          shots.push({
            id: `shot-${n.id}`,
            nodeId: n.id,
            thumbnail: (n.type === 'videoGen'
              ? (n.data.videoThumbnail || n.data.thumbnail || n.data.assetUrl)
              : (n.data.outputUrl || n.data.thumbnail || n.data.assetUrl)) as string | undefined,
            // For video shots, outputUrl is the .mp4; for image shots it's
            // the generated image. Fall back to assetUrl/thumbnail for
            // upload/reference nodes that don't have an outputUrl.
            mediaUrl: (n.data.outputUrl || n.data.assetUrl || n.data.thumbnail) as string | undefined,
            label: n.data.label as string,
            hasVideo: n.type === 'videoGen',
            order: i,
          })
        } else {
          // Placeholder for gap
          shots.push({
            id: `placeholder-${scene.id}-${i}`,
            nodeId: '',
            thumbnail: undefined,
            label: undefined,
            hasVideo: false,
            order: i,
          })
        }
      }
      return { ...scene, shots }
    })
  }, [scenes, allNodes])

  const onConnect = useCallback((params: Connection) => {
    if (!allowDocumentMutation) {
      return
    }
    if ((params.source && lockedNodeIdsRef.current.has(params.source)) || (params.target && lockedNodeIdsRef.current.has(params.target))) {
      toast.error('This node is being edited by another collaborator')
      return
    }

    if (isValidConnection(params)) {
      commands.connect(params)
      // Force React Flow to re-measure the source/target handles. Without
      // this, edges connected to handles whose layout shifted after first
      // measurement (e.g. when the conditional reference-in handle first
      // mounts, or when zIndex/CSS recently changed) had stale cached
      // positions — the edge was added to state but its SVG path couldn't
      // resolve to real coordinates so nothing drew until a page refresh
      // re-measured from scratch.
      if (params.source) updateNodeInternals(params.source)
      if (params.target) updateNodeInternals(params.target)
    } else {
      const error = getConnectionError(params.sourceHandle ?? null, params.targetHandle ?? null)
      toast.error(error, {
        description: 'These node types are not compatible',
        duration: 3000,
      })
    }
  }, [allowDocumentMutation, commands, updateNodeInternals])

  // Drag-to-disconnect: grabbing an edge's endpoint and dropping it either
  // on another handle (reconnect) or empty canvas (detach) is the standard
  // way to rewire node graphs. @xyflow/react v12 only enables this when
  // `onReconnect` is supplied — without it, edges are otherwise immovable
  // once drawn and the only way to remove one is to select it and press
  // Delete, or use the cut tool. The ref tracks whether the drag ended on a
  // valid handle; onReconnectEnd uses it to tell "dropped on a new target"
  // apart from "dropped on empty space, detach it".
  const edgeReconnectSuccessfulRef = useRef(true)

  const onReconnectStart = useCallback(() => {
    edgeReconnectSuccessfulRef.current = false
  }, [])

  const onReconnect = useCallback((oldEdge: Edge, newConnection: Connection) => {
    edgeReconnectSuccessfulRef.current = true
    if (!allowDocumentMutation) return
    if ((newConnection.source && lockedNodeIdsRef.current.has(newConnection.source))
      || (newConnection.target && lockedNodeIdsRef.current.has(newConnection.target))) {
      toast.error('This node is being edited by another collaborator')
      return
    }
    if (!isValidConnection(newConnection)) {
      const error = getConnectionError(newConnection.sourceHandle ?? null, newConnection.targetHandle ?? null)
      toast.error(error, { description: 'These node types are not compatible', duration: 3000 })
      return
    }
    commands.deleteEdge(oldEdge.id)
    commands.connect(newConnection)
    if (newConnection.source) updateNodeInternals(newConnection.source)
    if (newConnection.target) updateNodeInternals(newConnection.target)
  }, [allowDocumentMutation, commands, updateNodeInternals])

  const onReconnectEnd = useCallback((_event: unknown, edge: Edge) => {
    if (!edgeReconnectSuccessfulRef.current && allowDocumentMutation) {
      commands.deleteEdge(edge.id)
    }
    edgeReconnectSuccessfulRef.current = true
  }, [allowDocumentMutation, commands])

  const [minimapOpen, setMinimapOpen] = useState(true)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; flowPos: { x: number; y: number } } | null>(null)
  const { fitView, screenToFlowPosition, setCenter, getNodes, getEdges, getViewport } = useReactFlow()
  const flowRef = useRef<HTMLDivElement>(null)

  // Drag-to-create: dragging a connection off an output handle and
  // releasing it on empty canvas (instead of another handle) opens a small
  // "what do you want here" menu instead of just dropping the connection.
  // Picking one creates that node at the drop point and wires the original
  // handle straight into it — no separate add-node-then-connect step.
  const connectStartRef = useRef<{ nodeId: string; handleId: string | null; handleType: 'source' | 'target' | null } | null>(null)
  const [pendingConnection, setPendingConnection] = useState<{
    x: number
    y: number
    flowPos: { x: number; y: number }
    sourceNodeId: string
    sourceHandleId: string
  } | null>(null)

  const onConnectStart = useCallback((_event: unknown, params: { nodeId: string | null; handleId: string | null; handleType: 'source' | 'target' | null }) => {
    connectStartRef.current = params.nodeId ? { nodeId: params.nodeId, handleId: params.handleId, handleType: params.handleType } : null
  }, [])

  const onConnectEnd = useCallback((event: MouseEvent | TouchEvent) => {
    const start = connectStartRef.current
    connectStartRef.current = null
    // Only offer this for a drag that started on a source (output) handle —
    // dragging from a target handle to empty space has no sensible "create
    // and wire up" interpretation here.
    if (!start || start.handleType !== 'source' || !start.handleId || !allowDocumentMutation) return
    const target = event.target as HTMLElement
    const droppedOnPane = target.classList?.contains('react-flow__pane')
    if (!droppedOnPane) return
    const point = 'changedTouches' in event ? event.changedTouches[0] : event
    const flowPos = screenToFlowPosition({ x: point.clientX, y: point.clientY })
    setPendingConnection({
      x: point.clientX,
      y: point.clientY,
      flowPos,
      sourceNodeId: start.nodeId,
      sourceHandleId: start.handleId,
    })
  }, [allowDocumentMutation, screenToFlowPosition])

  // Maps the handle the user dragged from to the target handle on the new
  // node, per the same compatibility table isValidConnection enforces.
  // video-out has no valid handle on an Image node at all, so that combo
  // returns null and the caller skips offering "Image" for it.
  const targetHandleFor = useCallback((sourceHandleId: string, newNodeType: 'imageGen' | 'videoGen'): string | null => {
    if (sourceHandleId === 'prompt-out') return 'prompt-in'
    if (sourceHandleId === 'image-out') return 'image-in'
    if (sourceHandleId === 'video-out') return newNodeType === 'videoGen' ? 'video-in' : null
    return null
  }, [])

  const handleCreateFromDrop = useCallback((newNodeType: 'imageGen' | 'videoGen') => {
    if (!pendingConnection) return
    const targetHandle = targetHandleFor(pendingConnection.sourceHandleId, newNodeType)
    const newNode = makeNode(newNodeType, pendingConnection.flowPos, undefined, activeSceneId)
    commands.createNode(newNode)
    if (targetHandle) {
      commands.connect({
        source: pendingConnection.sourceNodeId,
        sourceHandle: pendingConnection.sourceHandleId,
        target: newNode.id,
        targetHandle,
      })
      updateNodeInternals(pendingConnection.sourceNodeId)
      updateNodeInternals(newNode.id)
    }
    setPendingConnection(null)
  }, [pendingConnection, targetHandleFor, activeSceneId, commands, updateNodeInternals])

  const addNode = useCallback((type: string, flowPos?: { x: number; y: number }, initialData?: Record<string, any>) => {
    if (!allowDocumentMutation) return
    const pos = flowPos || screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
    commands.createNode(makeNode(type, pos, undefined, activeSceneId, initialData))
  }, [allowDocumentMutation, screenToFlowPosition, commands, activeSceneId])

  // The Canvas tour asks for a connected Prompt → Image pair so its node steps
  // point at real nodes. An empty canvas gets a starter pair (undoable like any
  // edit); otherwise the view just frames the nodes already there.
  useEffect(() => {
    const onSeed = () => {
      const existing = getNodes().filter((node) => node.type === 'prompt' || node.type === 'imageGen')
      if (existing.length || !allowDocumentMutation) {
        if (existing.length) fitView({ nodes: existing.map((node) => ({ id: node.id })), duration: 300, padding: 0.35, maxZoom: 1 })
        return
      }
      const center = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
      const prompt = makeNode('prompt', { x: center.x - 700, y: center.y - 250 }, undefined, activeSceneId, {
        text: 'A ceramic coffee cup on a marble table, soft morning light, product photo',
      })
      // A Prompt node is about 620px wide; leave a clear gap before the generator.
      const image = makeNode('imageGen', { x: center.x + 40, y: center.y - 250 }, undefined, activeSceneId)
      commands.createNode(prompt)
      commands.createNode(image)
      commands.connect({ source: prompt.id, sourceHandle: 'prompt-out', target: image.id, targetHandle: 'prompt-in' })
      window.setTimeout(() => {
        updateNodeInternals(prompt.id)
        updateNodeInternals(image.id)
        fitView({ nodes: [{ id: prompt.id }, { id: image.id }], duration: 300, padding: 0.35, maxZoom: 1 })
      }, 120)
    }
    window.addEventListener('spite:tour-seed-nodes', onSeed)
    return () => window.removeEventListener('spite:tour-seed-nodes', onSeed)
  }, [allowDocumentMutation, getNodes, fitView, screenToFlowPosition, commands, activeSceneId, updateNodeInternals])

  // Auto-populate a fresh Canvas board when opened from AI Creative Marketing ("Open in Canvas"):
  // 1. Reads instant pre-fetched seed from localStorage (zero duplicate LLM latency), falling back to API.
  // 2. Creates real Props / Character / Location / General folders in the project with canonical workspace assets.
  // 3. Populates PromptNode with active @mentions pointing to those folders + selected Omni VideoNode.
  // Use stable refs so Yjs/scene hydration re-renders never abort an in-flight seed!
  const handleTidyLayout = useCallback((silent = false) => {
    if (!allowDocumentMutation) return
    const currentSceneNodes = getNodes()
    const currentSceneEdges = getEdges()
    const patches = computeTidyBoardLayout(currentSceneNodes, currentSceneEdges)
    if (!patches.length) return
    commands.batch(({ patchNode, patchNodeData }) => {
      for (const item of patches) {
        patchNode(item.id, { position: item.position } as never)
        if (typeof item.width === 'number') {
          patchNodeData(item.id, { width: item.width })
        }
      }
    })
    window.setTimeout(() => {
      patches.forEach((p) => updateNodeInternals(p.id))
      fitView({
        nodes: patches.map((p) => ({ id: p.id })),
        duration: 320,
        padding: 0.2,
        maxZoom: 1,
      })
    }, 90)
    if (!silent) {
      toast.success('Canvas layout tidied')
    }
  }, [allowDocumentMutation, getNodes, getEdges, commands, updateNodeInternals, fitView])

  const marketingSeedDoneRef = useRef<string | null>(null)
  const marketingSeedInFlightRef = useRef<string | null>(null)
  const marketingSeedSceneRef = useRef<string>(activeSceneId)
  marketingSeedSceneRef.current = activeSceneId
  const marketingSeedFnsRef = useRef({ getNodes, getEdges, fitView, commands, updateNodeInternals, handleTidyLayout })
  marketingSeedFnsRef.current = { getNodes, getEdges, fitView, commands, updateNodeInternals, handleTidyLayout }

  useEffect(() => {
    if (!allowDocumentMutation || typeof window === 'undefined' || !projectId || !marketingSeedSceneRef.current) return
    const params = new URLSearchParams(window.location.search)
    const deliverableSeedId = params.get('marketingSeed')
    const approvalSeedId = params.get('marketingApprovalSeed')
    const storageKey = `nexoclip_canvas_seed:${projectId}`
    let cachedSeed: Record<string, unknown> | null = null
    try {
      const raw = window.localStorage.getItem(storageKey)
      if (raw) cachedSeed = JSON.parse(raw)
    } catch {
      cachedSeed = null
    }
    const seedKey = deliverableSeedId
      ? `deliverable:${deliverableSeedId}`
      : approvalSeedId
        ? `approval:${approvalSeedId}`
        : cachedSeed
          ? `cached:${projectId}`
          : ''
    if (!seedKey) return
    if (marketingSeedDoneRef.current === seedKey || marketingSeedInFlightRef.current === seedKey) return
    if (marketingSeedFnsRef.current.getNodes().length > 0) {
      marketingSeedDoneRef.current = seedKey
      try { window.localStorage.removeItem(storageKey) } catch {}
      return
    }
    marketingSeedInFlightRef.current = seedKey
    const wsId = params.get('marketingWorkspace') || ''
    const videoModelParam = params.get('videoModel') || ''
    const vmQs = videoModelParam ? `?videoModel=${encodeURIComponent(videoModelParam)}` : ''
    const seedEndpoint = deliverableSeedId
      ? `/api/marketing/deliverables/${encodeURIComponent(deliverableSeedId)}/canvas-seed${vmQs}`
      : approvalSeedId
        ? `/api/marketing/approvals/${encodeURIComponent(approvalSeedId)}/canvas-seed${vmQs}`
        : ''

    let unmounted = false
    ;(async () => {
      try {
        let seed: Record<string, unknown> | null = cachedSeed
        if (!seed && seedEndpoint) {
          const res = await fetch(seedEndpoint, {
            credentials: 'include',
            headers: wsId ? { 'x-workspace-id': wsId } : undefined,
          })
          if (!res.ok || unmounted) {
            if (marketingSeedInFlightRef.current === seedKey) marketingSeedInFlightRef.current = null
            return
          }
          const payload = await res.json().catch(() => null)
          seed = payload?.seed || null
        }
        if (!seed || unmounted || marketingSeedFnsRef.current.getNodes().length > 0) {
          if (marketingSeedInFlightRef.current === seedKey) marketingSeedInFlightRef.current = null
          return
        }
        const targetSceneId = marketingSeedSceneRef.current || activeSceneId

        // Step 1: Register assets & create real Canvas Folders (Props / Characters / Locations / General)
        type SeedAsset = { url?: string; mediaType?: string; filename?: string; workspaceAssetId?: string | null }
        type SeedFolder = { name?: string; tag?: string; type?: string; description?: string; assets?: SeedAsset[] }
        type CreatedMention = {
          folderId: string
          name: string
          selectedAssetIds: string[]
          selectedWorkspaceAssetIds?: string[]
        }

        const seedFolders: SeedFolder[] = Array.isArray(seed.folders) ? seed.folders : []
        const createdMentions: CreatedMention[] = []
        const visualPreviewCards: { label: string; url: string; mediaType: 'image' | 'video' | 'audio' }[] = []
        const activeWsId =
          wsId ||
          (typeof window !== 'undefined'
            ? window.sessionStorage.getItem('nexoclip_workspace_id') || window.localStorage.getItem('nexoclip_workspace_id') || ''
            : '')

        for (const folder of seedFolders) {
          if (unmounted) return
          const folderName = String(folder?.name || '').trim()
          const folderType = ['character', 'prop', 'location', 'general'].includes(String(folder?.type || ''))
            ? String(folder.type)
            : 'prop'
          if (!folderName || !Array.isArray(folder.assets) || !folder.assets.length) continue

          const assetIds: string[] = []
          const workspaceAssetIdsMap: Record<string, string> = {}
          const selectedWorkspaceIds: string[] = []

          for (const item of folder.assets) {
            const rawUrl = String(item?.url || '').trim()
            if (!rawUrl) continue
            const mediaType: 'image' | 'video' | 'audio' =
              item?.mediaType === 'video' || item?.mediaType === 'audio' ? item.mediaType : 'image'
            const canonicalWsId = item?.workspaceAssetId || workspaceAssetIdFromUrl(rawUrl)
            const rawWsMatch = rawUrl.match(/[?&]workspace_id=([^&#]+)/)
            const resolvedWsId = rawWsMatch ? decodeURIComponent(rawWsMatch[1]) : activeWsId
            const assetUrl = canonicalWsId
              ? `/api/assets/${canonicalWsId}/download${resolvedWsId ? `?workspace_id=${encodeURIComponent(resolvedWsId)}` : ''}`
              : rawUrl

            try {
              const regRes = await fetch(withBasePath('/api/assets'), {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  url: assetUrl,
                  type: mediaType,
                  filename: item?.filename || folderName,
                  projectId,
                }),
              })
              const regJson = await regRes.json().catch(() => null)
              const registeredId = regJson?.id ? String(regJson.id) : null
              if (regRes.ok && registeredId) {
                assetIds.push(registeredId)
                if (canonicalWsId) {
                  workspaceAssetIdsMap[registeredId] = canonicalWsId
                  selectedWorkspaceIds.push(canonicalWsId)
                }
              }
            } catch {
              // continue best-effort
            }

            if (mediaType === 'image' && visualPreviewCards.length < 14) {
              const cardLabel =
                folder.assets.length > 1 && item?.filename
                  ? String(item.filename).replace(/\.(png|jpe?g|webp)$/i, '').replace(/[-_]+/g, ' ')
                  : folderName
              visualPreviewCards.push({ label: cardLabel, url: assetUrl, mediaType })
            }
          }

          if (assetIds.length === 0) continue

          try {
            const folderRes = await fetch(withBasePath('/api/folders'), {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: folderName,
                description: folder.description || `Imported from AI Creative Marketing (${folderType})`,
                type: folderType,
                assetIds,
                workspaceAssetIds: workspaceAssetIdsMap,
                projectId,
              }),
            })
            const folderJson = await folderRes.json().catch(() => null)
            if (folderRes.ok && folderJson?.id) {
              createdMentions.push({
                folderId: String(folderJson.id),
                name: folderName,
                selectedAssetIds: assetIds,
                ...(selectedWorkspaceIds.length ? { selectedWorkspaceAssetIds: selectedWorkspaceIds } : {}),
              })
            }
          } catch {
            // continue best-effort
          }
        }

        if (createdMentions.length > 0) {
          window.dispatchEvent(new Event('folders-changed'))
        }
        if (unmounted || marketingSeedFnsRef.current.getNodes().length > 0) {
          if (marketingSeedInFlightRef.current === seedKey) marketingSeedInFlightRef.current = null
          return
        }

        const { commands: liveCommands, updateNodeInternals: liveUpdateNodeInternals, fitView: liveFitView } = marketingSeedFnsRef.current
        const finalSceneId = marketingSeedSceneRef.current || targetSceneId

        // Step 2: Build Brief Note + Reference Cards + Paired Prompt -> Video Nodes and compute clean 3-Zone Studio Grid upfront!
        const originX = 120
        const originY = 120
        const draftNodes: ReturnType<typeof makeNode>[] = []
        const draftEdges: Array<{ source: string; sourceHandle: string; target: string; targetHandle: string }> = []

        const seedSegments = Array.isArray(seed.segments)
          ? (seed.segments as Array<{
              title?: string
              duration?: string
              visualPrompt?: string
              renderedVideoUrl?: string | null
            }>).filter((s) => Boolean(s && (s.visualPrompt || s.title)))
          : []
        const isMultiClip = seedSegments.length > 1

        const previewItems: { label: string; url: string; mediaType: 'image' | 'video' | 'audio' }[] = visualPreviewCards.length
          ? visualPreviewCards
          : (Array.isArray(seed.productImages) ? (seed.productImages as { name?: string; url?: string }[]) : [])
              .slice(0, 4)
              .filter((img) => Boolean(img?.url))
              .map((img, idx) => ({
                label: img.name || `Product ${idx + 1}`,
                url: img.url!,
                mediaType: 'image' as const,
              }))

        const noteNode = makeNode('stickyNote', { x: originX, y: originY }, undefined, finalSceneId, {
          text: String(seed.briefNote || seed.projectName || ''),
          color: 'purple',
          width: previewItems.length > 1 ? 676 : 420,
          height: isMultiClip ? 280 : 250,
        })
        draftNodes.push(noteNode)

        previewItems.slice(0, 14).forEach((card, idx) => {
          const refNode = makeNode('reference', { x: originX, y: originY + 320 + idx * 240 }, card.label, finalSceneId, {
            thumbnail: card.url,
            label: card.label,
            mediaType: card.mediaType,
          })
          draftNodes.push(refNode)
        })

        if (isMultiClip) {
          seedSegments.forEach((seg, idx) => {
            const partLabel = String(seg.title || `Part ${idx + 1}`)
            const segPromptNode = makeNode('prompt', { x: originX + 786, y: originY + idx * 820 }, partLabel, finalSceneId, {
              text: String(seg.visualPrompt || seed.visualPrompt || ''),
              mentions: createdMentions,
              width: 460,
              height: 420,
            })
            draftNodes.push(segPromptNode)

            const segVideoNode = makeNode('videoGen', { x: originX + 1330, y: originY + idx * 820 }, partLabel, finalSceneId, {
              modelId: String(seed.modelId || 'seedance-2.5'),
              aspectRatio: String(seed.aspectRatio || '9:16'),
              duration: String(seg.duration || seed.duration || '20s'),
              resolution: String(seed.resolution || '720p'),
              enableAudio: seed.enableAudio !== false,
              ...(seg.renderedVideoUrl ? { outputUrl: String(seg.renderedVideoUrl) } : {}),
            })
            draftNodes.push(segVideoNode)

            draftEdges.push({
              source: segPromptNode.id,
              sourceHandle: 'prompt-out',
              target: segVideoNode.id,
              targetHandle: 'prompt-in',
            })
          })
        } else {
          const promptNode = makeNode('prompt', { x: originX + 786, y: originY }, undefined, finalSceneId, {
            text: String(seed.visualPrompt || ''),
            mentions: createdMentions,
            width: 460,
            height: 420,
          })
          draftNodes.push(promptNode)

          const videoNode = makeNode('videoGen', { x: originX + 1330, y: originY }, undefined, finalSceneId, {
            modelId: String(seed.modelId || 'seedance-2.5'),
            aspectRatio: String(seed.aspectRatio || '9:16'),
            duration: String(seed.duration || '8s'),
            resolution: String(seed.resolution || '720p'),
            enableAudio: seed.enableAudio !== false,
            ...(seed.renderedVideoUrl ? { outputUrl: String(seed.renderedVideoUrl) } : {}),
          })
          draftNodes.push(videoNode)

          draftEdges.push({
            source: promptNode.id,
            sourceHandle: 'prompt-out',
            target: videoNode.id,
            targetHandle: 'prompt-in',
          })
        }

        // Apply exact non-overlapping 3-Zone Studio Grid layout BEFORE committing nodes
        const layoutById = new Map(
          computeTidyBoardLayout(
            draftNodes as unknown as Node[],
            draftEdges.map((e, i) => ({ id: `draft-e-${i}`, ...e })) as Edge[],
            { originX, originY },
          ).map((p) => [p.id, p]),
        )
        const createdIds: string[] = []
        for (const n of draftNodes) {
          const aligned = layoutById.get(n.id)
          if (aligned) {
            n.position = aligned.position
            if (typeof aligned.width === 'number') n.data.width = aligned.width
          }
          liveCommands.createNode(n)
          createdIds.push(n.id)
        }
        for (const edge of draftEdges) {
          liveCommands.connect(edge)
        }

        marketingSeedDoneRef.current = seedKey
        marketingSeedInFlightRef.current = null
        try { window.localStorage.removeItem(storageKey) } catch {}

        // Clean query params so page refresh never re-triggers seeding.
        const cleanUrl = new URL(window.location.href)
        cleanUrl.searchParams.delete('marketingSeed')
        cleanUrl.searchParams.delete('marketingApprovalSeed')
        cleanUrl.searchParams.delete('marketingWorkspace')
        cleanUrl.searchParams.delete('videoModel')
        window.history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search)

        const label = String(seed.modelLabel || seed.modelId || 'Seedance 2.5 · Omni')
        toast.success(
          isMultiClip
            ? `${label} ready · ${seedSegments.length} video generations & ${createdMentions.length} folders wired`
            : createdMentions.length > 0
              ? `${label} ready · ${createdMentions.length} folders & @mentions wired`
              : `${label} Canvas board ready`,
        )

        window.setTimeout(() => {
          createdIds.forEach((nid) => liveUpdateNodeInternals(nid))
          liveFitView({ nodes: createdIds.map((nid) => ({ id: nid })), duration: 350, padding: 0.25, maxZoom: 1 })
        }, 180)
      } catch (err) {
        console.error('[canvas-seed] failed:', err)
        if (marketingSeedInFlightRef.current === seedKey) marketingSeedInFlightRef.current = null
      }
    })()
      return () => {
      unmounted = true
      if (marketingSeedInFlightRef.current === seedKey) {
        marketingSeedInFlightRef.current = null
      }
    }
  }, [allowDocumentMutation, projectId])

  // Realtime Split-View Bridge: accepts live updates pushed from AI Creative Marketing Chat
  // (`postMessage({ type: 'nexoclip:marketing-sync', seed })`) to add new Reference Sheet folders/cards,
  // upgrade single-clip boards to multi-clip `Prompt → Video` rows, or attach completed video outputs
  // without reloading or overwriting user-edited prompts!
  useEffect(() => {
    if (!allowDocumentMutation || typeof window === 'undefined' || !projectId) return
    let active = true

    const handleMarketingSync = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      const msg = event.data
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'nexoclip:tidy-layout') {
        marketingSeedFnsRef.current.handleTidyLayout(false)
        return
      }
      if (msg.type !== 'nexoclip:marketing-sync' || !msg.seed) return
      const seed = msg.seed as Record<string, unknown>
      const syncWsId =
        String(msg.workspaceId || '') ||
        window.sessionStorage.getItem('nexoclip_workspace_id') ||
        window.localStorage.getItem('nexoclip_workspace_id') ||
        ''

      try {
        type SeedAsset = { url?: string; mediaType?: string; filename?: string; workspaceAssetId?: string | null }
        type SeedFolder = { name?: string; tag?: string; type?: string; description?: string; assets?: SeedAsset[] }
        type CreatedMention = {
          folderId: string
          name: string
          selectedAssetIds: string[]
          selectedWorkspaceAssetIds?: string[]
        }

        // Load existing folders so we reuse & append rather than duplicating folders
        const existingFoldersRes = await fetch(withBasePath(`/api/folders?projectId=${encodeURIComponent(projectId)}`), {
          credentials: 'include',
          cache: 'no-store',
        }).catch(() => null)
        const existingFoldersJson = existingFoldersRes?.ok ? await existingFoldersRes.json().catch(() => []) : []
        const existingByName = new Map<string, { id: string; name: string; assetIds: string[] }>()
        if (Array.isArray(existingFoldersJson)) {
          for (const f of existingFoldersJson) {
            if (f?.id && f?.name) {
              existingByName.set(String(f.name).trim().toLowerCase(), {
                id: String(f.id),
                name: String(f.name),
                assetIds: Array.isArray(f.assets) ? f.assets.map((a: { id?: string }) => String(a?.id || '')).filter(Boolean) : [],
              })
            }
          }
        }

        const seedFolders: SeedFolder[] = Array.isArray(seed.folders) ? (seed.folders as SeedFolder[]) : []
        const syncedMentions: CreatedMention[] = []
        const newRefCards: { label: string; url: string; mediaType: 'image' | 'video' | 'audio' }[] = []
        let foldersMutated = false

        for (const folder of seedFolders) {
          if (!active) return
          const folderName = String(folder?.name || '').trim()
          const folderType = ['character', 'prop', 'location', 'general'].includes(String(folder?.type || ''))
            ? String(folder.type)
            : 'prop'
          if (!folderName || !Array.isArray(folder.assets) || !folder.assets.length) continue

          const assetIds: string[] = []
          const workspaceAssetIdsMap: Record<string, string> = {}
          const selectedWorkspaceIds: string[] = []

          for (const item of folder.assets) {
            const rawUrl = String(item?.url || '').trim()
            if (!rawUrl) continue
            const mediaType: 'image' | 'video' | 'audio' =
              item?.mediaType === 'video' || item?.mediaType === 'audio' ? item.mediaType : 'image'
            const canonicalWsId = item?.workspaceAssetId || workspaceAssetIdFromUrl(rawUrl)
            const rawWsMatch = rawUrl.match(/[?&]workspace_id=([^&#]+)/)
            const resolvedWsId = rawWsMatch ? decodeURIComponent(rawWsMatch[1]) : syncWsId
            const assetUrl = canonicalWsId
              ? `/api/assets/${canonicalWsId}/download${resolvedWsId ? `?workspace_id=${encodeURIComponent(resolvedWsId)}` : ''}`
              : rawUrl

            try {
              const regRes = await fetch(withBasePath('/api/assets'), {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  url: assetUrl,
                  type: mediaType,
                  filename: item?.filename || folderName,
                  projectId,
                }),
              })
              const regJson = await regRes.json().catch(() => null)
              const registeredId = regJson?.id ? String(regJson.id) : null
              if (regRes.ok && registeredId) {
                assetIds.push(registeredId)
                if (canonicalWsId) {
                  workspaceAssetIdsMap[registeredId] = canonicalWsId
                  selectedWorkspaceIds.push(canonicalWsId)
                }
              }
            } catch {}

            if (mediaType === 'image' && newRefCards.length < 14) {
              const cardLabel =
                folder.assets.length > 1 && item?.filename
                  ? String(item.filename).replace(/\.(png|jpe?g|webp)$/i, '').replace(/[-_]+/g, ' ')
                  : folderName
              newRefCards.push({ label: cardLabel, url: assetUrl, mediaType })
            }
          }

          if (!assetIds.length) continue
          const existing = existingByName.get(folderName.toLowerCase())
          if (existing) {
            syncedMentions.push({
              folderId: existing.id,
              name: existing.name,
              selectedAssetIds: assetIds,
              ...(selectedWorkspaceIds.length ? { selectedWorkspaceAssetIds: selectedWorkspaceIds } : {}),
            })
          } else {
            try {
              const folderRes = await fetch(withBasePath('/api/folders'), {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  name: folderName,
                  description: folder.description || `Imported from AI Creative Marketing (${folderType})`,
                  type: folderType,
                  assetIds,
                  workspaceAssetIds: workspaceAssetIdsMap,
                  projectId,
                }),
              })
              const folderJson = await folderRes.json().catch(() => null)
              if (folderRes.ok && folderJson?.id) {
                foldersMutated = true
                syncedMentions.push({
                  folderId: String(folderJson.id),
                  name: folderName,
                  selectedAssetIds: assetIds,
                  ...(selectedWorkspaceIds.length ? { selectedWorkspaceAssetIds: selectedWorkspaceIds } : {}),
                })
              }
            } catch {}
          }
        }

        if (foldersMutated) {
          window.dispatchEvent(new Event('folders-changed'))
        }
        if (!active) return

        const { getNodes: liveGetNodes, commands: liveCommands, updateNodeInternals: liveUpdateNodeInternals, fitView: liveFitView } =
          marketingSeedFnsRef.current
        const currentNodes = liveGetNodes()
        const sceneId = marketingSeedSceneRef.current || 'scene-1'
        const createdIds: string[] = []
        const originX = 120
        const originY = 120

        // 1) Add any missing Reference Sheet cards onto the board
        const existingRefUrls = new Set(
          currentNodes
            .filter((n) => n.type === 'reference')
            .map((n) => String((n.data as Record<string, unknown>)?.thumbnail || '').split('?')[0])
            .filter(Boolean),
        )
        let refIdx = currentNodes.filter((n) => n.type === 'reference').length
        for (const card of newRefCards) {
          const baseKey = card.url.split('?')[0]
          if (existingRefUrls.has(baseKey)) continue
          existingRefUrls.add(baseKey)
          const refPos = {
            x: originX + (refIdx % 2) * 230,
            y: originY + 360 + Math.floor(refIdx / 2) * 250,
          }
          refIdx += 1
          const refNode = makeNode('reference', refPos, card.label, sceneId, {
            thumbnail: card.url,
            label: card.label,
            mediaType: card.mediaType,
          })
          liveCommands.createNode(refNode)
          createdIds.push(refNode.id)
        }

        // 2) Sync multi-clip or single-clip Prompt -> Video generation rows
        const seedSegments = Array.isArray(seed.segments)
          ? (seed.segments as Array<{
              title?: string
              duration?: string
              visualPrompt?: string
              renderedVideoUrl?: string | null
            }>).filter((s) => Boolean(s && (s.visualPrompt || s.title)))
          : []
        const existingVideoNodes = currentNodes.filter((n) => n.type === 'videoGen')
        const existingPromptNodes = currentNodes.filter((n) => n.type === 'prompt')

        if (seedSegments.length > 1 && existingVideoNodes.length < seedSegments.length) {
          // Update Row 0 if a single placeholder row exists and hasn't rendered yet, then append Rows 1..N-1
          const rowGap = 440
          seedSegments.forEach((seg, idx) => {
            const partLabel = String(seg.title || `Part ${idx + 1}`)
            if (idx < existingVideoNodes.length && idx < existingPromptNodes.length) {
              const vNode = existingVideoNodes[idx]
              const pNode = existingPromptNodes[idx]
              const vData = (vNode.data || {}) as Record<string, unknown>
              if (!vData.outputUrl) {
                liveCommands.patchNodeData(pNode.id, {
                  label: partLabel,
                  text: String(seg.visualPrompt || seed.visualPrompt || ''),
                  ...(syncedMentions.length ? { mentions: syncedMentions } : {}),
                })
                liveCommands.patchNodeData(vNode.id, {
                  label: partLabel,
                  modelId: String(seed.modelId || vData.modelId || 'seedance-2.5'),
                  duration: String(seg.duration || seed.duration || '20s'),
                  aspectRatio: String(seed.aspectRatio || vData.aspectRatio || '9:16'),
                  resolution: String(seed.resolution || vData.resolution || '720p'),
                  ...(seg.renderedVideoUrl ? { outputUrl: String(seg.renderedVideoUrl) } : {}),
                })
              }
              return
            }
            const rowY = originY + idx * rowGap
            const segPromptNode = makeNode('prompt', { x: originX + 510, y: rowY }, partLabel, sceneId, {
              text: String(seg.visualPrompt || seed.visualPrompt || ''),
              mentions: syncedMentions,
              width: 420,
              height: 340,
            })
            liveCommands.createNode(segPromptNode)
            createdIds.push(segPromptNode.id)

            const segVideoNode = makeNode('videoGen', { x: originX + 990, y: rowY }, partLabel, sceneId, {
              modelId: String(seed.modelId || 'seedance-2.5'),
              aspectRatio: String(seed.aspectRatio || '9:16'),
              duration: String(seg.duration || seed.duration || '20s'),
              resolution: String(seed.resolution || '720p'),
              enableAudio: seed.enableAudio !== false,
              ...(seg.renderedVideoUrl ? { outputUrl: String(seg.renderedVideoUrl) } : {}),
            })
            liveCommands.createNode(segVideoNode)
            createdIds.push(segVideoNode.id)

            liveCommands.connect({
              source: segPromptNode.id,
              sourceHandle: 'prompt-out',
              target: segVideoNode.id,
              targetHandle: 'prompt-in',
            })
          })
        } else if (seedSegments.length > 1) {
          // Attach newly rendered segment videos onto matching VideoNodes
          seedSegments.forEach((seg, idx) => {
            if (!seg.renderedVideoUrl || !existingVideoNodes[idx]) return
            const vNode = existingVideoNodes[idx]
            const vData = (vNode.data || {}) as Record<string, unknown>
            if (!vData.outputUrl) {
              liveCommands.patchNodeData(vNode.id, { outputUrl: String(seg.renderedVideoUrl) })
            }
          })
        } else if (seedSegments.length <= 1 && existingVideoNodes.length === 1 && existingPromptNodes.length === 1) {
          // Single-clip Step 1 -> Step 2 upgrade: wire newly arrived @Location / @Prop mentions into unrendered Row 0
          const vNode = existingVideoNodes[0]
          const pNode = existingPromptNodes[0]
          const vData = (vNode.data || {}) as Record<string, unknown>
          if (!vData.outputUrl && seed.visualPrompt) {
            liveCommands.patchNodeData(pNode.id, {
              text: String(seed.visualPrompt),
              ...(syncedMentions.length ? { mentions: syncedMentions } : {}),
            })
            liveCommands.patchNodeData(vNode.id, {
              modelId: String(seed.modelId || vData.modelId || 'seedance-2.5'),
              duration: String(seed.duration || vData.duration || '8s'),
              aspectRatio: String(seed.aspectRatio || vData.aspectRatio || '9:16'),
              resolution: String(seed.resolution || vData.resolution || '720p'),
              ...(seed.renderedVideoUrl ? { outputUrl: String(seed.renderedVideoUrl) } : {}),
            })
          } else if (seed.renderedVideoUrl && !vData.outputUrl) {
            liveCommands.patchNodeData(vNode.id, { outputUrl: String(seed.renderedVideoUrl) })
          }
        } else if (seed.renderedVideoUrl && existingVideoNodes[0]) {
          const vNode = existingVideoNodes[0]
          const vData = (vNode.data || {}) as Record<string, unknown>
          if (!vData.outputUrl) {
            liveCommands.patchNodeData(vNode.id, { outputUrl: String(seed.renderedVideoUrl) })
          }
        }

        if (createdIds.length > 0) {
          toast.success(`Live synced from Chat (${createdIds.length} new Canvas items)`)
          window.setTimeout(() => {
            createdIds.forEach((nid) => liveUpdateNodeInternals(nid))
            marketingSeedFnsRef.current.handleTidyLayout(true)
          }, 160)
        }
      } catch (err) {
        console.error('[marketing-live-sync] failed:', err)
      }
    }

    window.addEventListener('message', handleMarketingSync)
    return () => {
      active = false
      window.removeEventListener('message', handleMarketingSync)
    }
  }, [allowDocumentMutation, projectId])

  // Scene handlers. Name = highest existing "Scene N" + 1 so deletes
  // don't reuse numbers (deleting Scene 3 then adding a new one gives
  // you Scene 6, not Scene 3 again — names monotonically increase
  // like shot numbers do, which avoids confusion when a node is
  // tagged to "Scene 3" and a different scene later wears that name).
  const handleAddScene = useCallback(() => {
    if (!allowDocumentMutation) return
    let maxNum = 0
    for (const s of scenes) {
      const m = s.name.match(/^Scene (\d+)$/)
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10))
    }
    commands.createScene(`Scene ${maxNum + 1}`)
    setSelectedNodeIds([])
  }, [allowDocumentMutation, commands, scenes])

  // Delete a scene: remove the scene itself, every node tagged with
  // that sceneId, and every edge between those nodes. The durable
  // realtime runtime persists and projects those deletions.
  //
  // If the active scene is being deleted, switch to the previous scene
  // in the list (or the first one if we're deleting the first scene)
  // before the removal so the user isn't left looking at an empty
  // canvas with no active sceneId.
  const handleDeleteScene = useCallback((sceneId: string) => {
    if (!allowDocumentMutation) return
    commands.deleteScene(sceneId)
    setSelectedNodeIds([])
  }, [allowDocumentMutation, commands])

  // Asset handlers
  const handleSelectAsset = useCallback((asset: Asset) => {}, [])

  const [isDragOver, setIsDragOver] = useState(false)

  // Handle drag over canvas - accept both internal assets and desktop files
  const handleDragOver = useCallback((e: React.DragEvent) => {
    const hasAsset = e.dataTransfer.types.includes('asset')
    const hasFiles = e.dataTransfer.types.includes('Files')
    const hasFolderAssets = e.dataTransfer.types.includes('folder-assets')
    if (!hasAsset && !hasFiles && !hasFolderAssets) return

    e.preventDefault()
    if (!allowDocumentMutation) {
      e.dataTransfer.dropEffect = 'none'
      setIsDragOver(false)
      return
    }

    e.dataTransfer.dropEffect = 'copy'
    if (hasFiles) setIsDragOver(true)
  }, [allowDocumentMutation])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    // Only hide overlay if leaving the canvas entirely
    if (!e.currentTarget.contains(e.relatedTarget as Element)) {
      setIsDragOver(false)
    }
  }, [])

  // Handle drop - desktop files or internal assets
  const handleDrop = useCallback((e: React.DragEvent) => {
    setIsDragOver(false)

    const files = Array.from(e.dataTransfer.files).filter(f =>
      f.type.startsWith('image/') ||
      f.type.startsWith('video/') ||
      f.type.startsWith('audio/'),
    )
    const folderData = e.dataTransfer.getData('folder-assets')
    const assetData = e.dataTransfer.getData('asset')
    const recognizedDrop = files.length > 0 || Boolean(folderData) || Boolean(assetData)
    if (recognizedDrop) {
      e.preventDefault()
    }

    if (!allowDocumentMutation) return

    // Desktop file drop
    if (files.length > 0) {
      files.forEach((file, i) => {
        const pos = screenToFlowPosition({ x: e.clientX + i * 20, y: e.clientY + i * 20 })
        pasteImageFile(file, pos)
      })
      return
    }

    // Whole-folder drop from the sidebar's category panel: spawn one
    // reference node per asset, laid out as a small grid so they don't
    // stack on top of each other.
    if (folderData) {
      try {
        const payload = JSON.parse(folderData) as {
          folderName?: string
          assets: { id: string; r2_url: string; type?: string; prompt?: string; workspaceAssetId?: string }[]
        }
        const flowPos = screenToFlowPosition({ x: e.clientX, y: e.clientY })
        const cols = Math.min(3, Math.max(1, payload.assets.length))
        const gap = 360
        const stamp = Date.now()
        const newNodes: Node[] = payload.assets.map((asset, i) => {
          const col = i % cols
          const row = Math.floor(i / cols)
          return {
            id: `ref-${stamp}-${i}`,
            type: 'reference',
            position: { x: flowPos.x + col * gap, y: flowPos.y + row * gap },
            data: {
              assetId: asset.id,
              thumbnail: asset.r2_url,
              // Same workspace asset a folder mention sends, so Trust on this
              // node covers the mention too.
              ...(asset.workspaceAssetId ? { workspaceAssetId: asset.workspaceAssetId } : {}),
              label: payload.folderName || asset.prompt || 'Reference',
              mediaType: asset.type === 'video' ? 'video' : 'image',
              // Tag with the currently-active scene so the node shows on
              // the scene the user actually dropped it into, instead of
              // being filtered out everywhere (no sceneId = no scene
              // filter ever matches).
              sceneId: activeSceneId,
            },
          } as Node
        })
        commands.batch(({ createNode }) => {
          for (const node of newNodes) {
            createNode(node)
          }
        })
        // Auto-protect every asset we just dropped.
        for (const asset of payload.assets) {
          if (!asset.id) continue
          fetch(withBasePath(`/api/assets/${asset.id}`), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ used_in_canvas: true }),
          }).catch(() => {})
        }
        window.dispatchEvent(new CustomEvent('asset-status-changed'))
        return
      } catch (error) {
        console.error('Folder drop error:', error)
        toast.error("Couldn't add that folder to the canvas — try dropping it again.")
      }
    }

    // Internal asset drop from assets panel
    if (!assetData) return

    try {
      const asset = JSON.parse(assetData)
      const flowPos = screenToFlowPosition({ x: e.clientX, y: e.clientY })

      // Create node for this asset. Tag with the active scene so it
      // shows on the scene the user actually dropped it into.
      const newNode: Node = {
        id: `ref-${Date.now()}`,
        type: 'reference',
        position: flowPos,
        data: {
          assetId: asset.id,
          thumbnail: asset.r2_url,
          ...(typeof asset.workspaceAssetId === 'string' ? { workspaceAssetId: asset.workspaceAssetId } : {}),
          label: asset.prompt || 'Reference',
          mediaType: asset.type === 'video' ? 'video' : 'image',
          sceneId: activeSceneId,
        },
      }

      commands.createNode(newNode)

      // Mark asset as protected
      fetch(withBasePath(`/api/assets/${asset.id}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ used_in_canvas: true })
      }).then(() => {
        window.dispatchEvent(new CustomEvent('asset-status-changed'))
      }).catch(() => {})
    } catch (error) {
      console.error('Drop error:', error)
      toast.error("Couldn't add that asset to the canvas — try dropping it again.")
    }
  }, [allowDocumentMutation, screenToFlowPosition, commands, activeSceneId])

  // Shot click - center on node
  const handleShotClick = useCallback((sceneId: string, shotId: string) => {
    const shot = scenesWithShots.find(s => s.id === sceneId)?.shots.find(sh => sh.id === shotId)
    if (shot) {
      const node = allNodes.find(n => n.id === shot.nodeId)
      if (node) {
        setCenter(node.position.x + 200, node.position.y + 150, { zoom: 1, duration: 300 })
        setSelectedNodeIds([node.id])
      }
    }
  }, [scenesWithShots, allNodes, setCenter])

  const deleteSelected = useCallback(() => {
    if (!allowDocumentMutation) return
    const selectedIds = new Set(selectedNodeIds.filter((nodeId) => !lockedNodeIdsRef.current.has(nodeId)))
    if (selectedIds.size === 0) {
      if (selectedNodeIds.length > 0) toast.error('This node is being edited by another collaborator')
      return
    }

    const toDelete = allNodes.filter((node) => selectedIds.has(node.id))
    // Deleting a group frame releases its members in place.
    deleteNodesWithGroups(commands, allNodes, [...selectedIds])
    setSelectedNodeIds([])

    // Only unprotect assets no remaining node (in any scene) still shows;
    // the same image is often placed on several nodes.
    const stillUsed = new Set<string>()
    for (const node of allNodes) {
      if (selectedIds.has(node.id)) continue
      for (const value of [node.data?.assetId, node.data?.thumbnail, node.data?.outputUrl]) {
        if (typeof value === 'string' && value) stillUsed.add(value)
      }
    }
    for (const node of toDelete) {
      const assetId = node.data?.assetId as string | undefined
      const thumbnail = node.data?.thumbnail as string | undefined
      if ((assetId && stillUsed.has(assetId)) || (!assetId && thumbnail && stillUsed.has(thumbnail))) continue
      if (assetId) {
        fetch(withBasePath(`/api/assets/${assetId}`), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ used_in_canvas: false }),
        }).then(() => {
          window.dispatchEvent(new CustomEvent('asset-status-changed'))
        }).catch(() => {})
      } else if (thumbnail) {
        fetch(withBasePath(`/api/assets/by-url`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId, url: thumbnail, used_in_canvas: false }),
        }).then(() => {
          window.dispatchEvent(new CustomEvent('asset-status-changed'))
        }).catch(() => {})
      }
    }
  }, [allowDocumentMutation, allNodes, commands, projectId, selectedNodeIds])

  const duplicateSelected = useCallback(() => {
    if (!allowDocumentMutation || selectedNodeIds.length === 0) return
    // Duplicating a group frame duplicates its members with it.
    const duplicateIds = commands.duplicateNodes(withGroupMembers(selectedNodeIds, allNodes as GroupableNode[]))
    if (duplicateIds.length > 0) {
      setSelectedNodeIds(duplicateIds)
    }
  }, [allNodes, allowDocumentMutation, commands, selectedNodeIds])

  // Paste copied nodes: group members keep their (relative) place in the
  // pasted copy of their frame; everything else is offset by 40px.
  const pasteClipboardNodes = useCallback(() => {
    const idMap = new Map(clipboardNodes.map((node) => [node.id, makeId()]))
    const existingIds = new Set(allNodes.map((node) => node.id))
    const copies = remapParents(clipboardNodes.map((node) => {
      const parentCopied = Boolean(node.parentId && idMap.has(node.parentId))
      return {
        ...node,
        id: idMap.get(node.id)!,
        position: parentCopied ? node.position : { x: node.position.x + 40, y: node.position.y + 40 },
        data: { ...(node.data as Record<string, unknown>) },
      }
    }), idMap, existingIds)
    commands.batch(({ createNode }) => {
      for (const copy of parentsFirst(copies)) {
        createNode(copy)
      }
    })
    setSelectedNodeIds(copies.map((node) => node.id))
  }, [allNodes, commands])

  // Paste image file as reference node - uploads to R2 for persistence
  const pasteImageFile = useCallback(async (file: File, pos?: { x: number; y: number }) => {
    if (!allowDocumentMutation) return
    const flowPos = pos || screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
    const nodeLabel = uploadedMediaLabel(file.name)
    const n = makeNode('reference', flowPos, nodeLabel, activeSceneId)
    
    // Create temp blob URL for immediate display
    const isVideoFile = file.type.startsWith('video/')
    const isAudioFile = file.type.startsWith('audio/')
    const tempUrl = URL.createObjectURL(file)
    const mediaType = isAudioFile ? 'audio' : isVideoFile ? 'video' : 'image'
    n.data = { ...n.data, isUploading: true, mediaType }
    setLocalUploadPreview(n.id, tempUrl)
    commands.createNode(n)
    
    // Proxy every browser upload through the authenticated application route.
    // Browsers never contact R2 directly, so bucket CORS is irrelevant.
    try {
      const { url: proxyUrl } = await uploadMediaFile(file, { filename: file.name })

      // Update node with proxy URL
      commands.patchNodeData(n.id, {
        thumbnail: proxyUrl,
        isUploading: false,
        uploadError: undefined,
      })

      // Record in assets with proxy URL and mark as protected (used in canvas)
      const assetRes = await fetch(withBasePath('/api/assets'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: proxyUrl, type: mediaType, filename: file.name, projectId }),
      })
      const assetData = await assetRes.json()
      console.log('Asset recorded:', { assetData, status: assetRes.status })

      // Stash the asset's generation_history id on the node so the
      // node toolbar's "Add to folder" flow can pre-select it without
      // needing the modal to look it up by URL.
      if (assetData?.id) {
        commands.patchNodeData(n.id, {
          thumbnail: proxyUrl,
          isUploading: false,
          uploadError: undefined,
          assetId: assetData.id,
        })
      }

      // Asset is now recorded and protected (used_in_canvas = true)
      window.dispatchEvent(new CustomEvent('asset-status-changed'))

      // The real URL is in the node now; drop (and revoke) the local preview.
      setLocalUploadPreview(n.id, null)
    } catch (error) {
      console.error('Failed to upload media:', error)
      // Surface the failure — the previous silent catch left users
      // with a node that worked in the current session and then died
      // on reload because the blob URL was scoped to the session.
      const msg = error instanceof Error ? error.message : 'Upload failed'
      toast.error(`${mediaType} upload failed: ${msg.split(':')[0]}. Drop again to retry.`)
      // The local preview stays in this tab for this session only; the
      // shared node just records the failure.
      commands.patchNodeData(n.id, {
        isUploading: false,
        uploadError: true,
      })
    }
  }, [allowDocumentMutation, screenToFlowPosition, commands, activeSceneId])

  // Keyboard shortcuts
  useEffect(() => {
    function isEditingText(target: EventTarget | null): boolean {
      const el = target as HTMLElement | null
      if (!el || !el.tagName) return false
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return true
      // contentEditable elements (the mention-textarea editor surface) have
      // tagName 'DIV', so the older INPUT/TEXTAREA check missed them — that's
      // why Backspace inside a prompt was bubbling up and deleting the node.
      if (el.isContentEditable) return true
      // Also bail if we're inside one (e.g. an inline chip inside the editor).
      if (el.closest?.('[contenteditable="true"]')) return true
      return false
    }

    function onKeyDown(e: KeyboardEvent) {
      if (isEditingText(e.target)) return

      const ctrl = e.ctrlKey || e.metaKey
      // Shift and CapsLock turn e.key into 'Z', which broke Ctrl+Shift+Z and
      // every shortcut while CapsLock was on.
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
      // Ctrl+Shift+R/Ctrl+Shift+V etc. stay with the browser.
      const plainCtrl = ctrl && !e.shiftKey && !e.altKey

      // Undo/Redo
      if (ctrl && key === 'z' && !e.shiftKey) { e.preventDefault(); undo() }
      if (ctrl && key === 'z' && e.shiftKey) { e.preventDefault(); redo() }
      if (ctrl && key === 'y') { e.preventDefault(); redo() }

      // Node type shortcuts
      if (plainCtrl && key === 'n') { e.preventDefault(); addNode('imageGen') }
      if (plainCtrl && key === 'k') { e.preventDefault(); addNode('videoGen') }
      if (plainCtrl && key === 't') { e.preventDefault(); addNode('prompt') }
      if (plainCtrl && key === 'r') { e.preventDefault(); addNode('reference') }

      // Edit shortcuts
      if (plainCtrl && key === 'c') {
        e.preventDefault()
        const selectedIds = new Set(withGroupMembers(selectedNodeIds, nodes as GroupableNode[]))
        clipboardNodes = nodes
          .filter((node) => selectedIds.has(node.id))
          .map((node) => ({ ...node, data: { ...(node.data as Record<string, unknown>) } }))
      }
      if (plainCtrl && key === 'x') {
        e.preventDefault()
        const selectedIds = new Set(withGroupMembers(selectedNodeIds, nodes as GroupableNode[]))
        clipboardNodes = nodes
          .filter((node) => selectedIds.has(node.id))
          .map((node) => ({ ...node, data: { ...(node.data as Record<string, unknown>) } }))
        deleteSelected()
      }
      // Ctrl+V for internal node clipboard — image paste is handled by onPaste
      if (allowDocumentMutation && plainCtrl && key === 'v' && clipboardNodes.length) {
        pasteClipboardNodes()
      }
      if (plainCtrl && key === 'd') { e.preventDefault(); duplicateSelected() }
      // Ctrl+G groups the selection; Ctrl+Shift+G ungroups selected frames.
      if (allowDocumentMutation && ctrl && !e.altKey && key === 'g') {
        e.preventDefault()
        if (e.shiftKey) ungroupNodesWithCommands(commands, allNodes, selectedNodeIds)
        else {
          const frameId = groupNodesWithCommands(commands, allNodes, selectedNodeIds)
          if (frameId) setSelectedNodeIds([frameId])
        }
      }

      // Delete — only the dedicated Delete key (NOT Backspace). Backspace
      // is too easy to hit by accident while editing prompts and was
      // wiping nodes; users can still use the toolbar's trash button or
      // the Delete key for explicit removal.
      if (e.key === 'Delete') deleteSelected()

      if (e.key === 'Escape') {
        setContextMenu(null)
        setActiveTool((tool) => (PLACEMENT_TOOLS[tool] || tool === 'pen' || tool === 'eraser' ? 'select' : tool))
      }
      // V / H: select & hand navigation (plain keys only).
      if (!ctrl && !e.altKey && !e.shiftKey) {
        if (key === 'v') setActiveTool('select')
        if (key === 'h') setActiveTool('hand')
      }
      // C / N / T / P / E: comment, sticky note, text, pen, eraser (plain keys only; Ctrl+C/N/T
      // keep their copy / add-node meanings).
      if (!ctrl && !e.altKey && !e.shiftKey && allowDocumentMutation) {
        if (key === 'c') setActiveTool('comment')
        if (key === 'n') setActiveTool('note')
        if (key === 't') setActiveTool('text')
        if (key === 'p') setActiveTool('pen')
        if (key === 'e') setActiveTool('eraser')
      }
    }

    // Paste — media from the system clipboard (an image, or a copied video/audio file)
    // takes priority; falls back to node clipboard
    function onPaste(e: ClipboardEvent) {
      if (isEditingText(e.target)) return
      const isMedia = (type: string) => /^(image|video|audio)\//.test(type)
      const copiedFiles = Array.from(e.clipboardData?.files ?? []).filter(file => isMedia(file.type))
      const files = copiedFiles.length
        ? copiedFiles
        : Array.from(e.clipboardData?.items ?? [])
          .filter(item => item.kind === 'file' && isMedia(item.type))
          .map(item => item.getAsFile())
          .filter((file): file is File => Boolean(file))
      if (files.length) {
        e.preventDefault()
        const center = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
        files.forEach((file, i) => pasteImageFile(file, { x: center.x + i * 20, y: center.y + i * 20 }))
        return
      }
      // No media in clipboard — paste copied nodes if any
      if (allowDocumentMutation && clipboardNodes.length) {
        e.preventDefault()
        pasteClipboardNodes()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('paste', onPaste)
    }
  }, [addNode, allNodes, allowDocumentMutation, commands, deleteSelected, duplicateSelected, nodes, pasteClipboardNodes, pasteImageFile, redo, screenToFlowPosition, selectedNodeIds, undo])

  const onContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const flowPos = screenToFlowPosition({ x: e.clientX, y: e.clientY })
    setContextMenu({ x: e.clientX, y: e.clientY, flowPos })
  }, [screenToFlowPosition])

  const remotePresence = useMemo(
    () => projectRemotePresence(realtimePeers, { now: presenceNow }),
    [realtimePeers, presenceNow],
  )
  // Other tabs of this same browser are not other people: don't draw their
  // selection/cursor or list them as guests. (Their editing/drag locks still
  // count, so one prompt can't be edited from two tabs at once.)
  const visiblePresence = useMemo(
    () => remotePresence.filter((peer) => !peer.deviceId || peer.deviceId !== localDeviceId),
    [localDeviceId, remotePresence],
  )
  const lockedNodeMembershipKey = useMemo(() => {
    const locks = new Set<string>()
    for (const peer of remotePresence) {
      // Drag locks and focused editors are both exclusive node ownership
      // signals. Awareness gives peers immediate UI blocking; the server
      // lease still resolves races when a mutation is claimed.
      if (peer.lock?.nodeId) locks.add(peer.lock.nodeId)
      if (peer.editing?.nodeId) locks.add(peer.editing.nodeId)
    }
    return Array.from(locks).sort().join('\u0000')
  }, [remotePresence])
  const lockedNodeIds = useMemo(
    () => new Set(lockedNodeMembershipKey ? lockedNodeMembershipKey.split('\u0000') : []),
    [lockedNodeMembershipKey],
  )
  lockedNodeIdsRef.current = lockedNodeIds

  const onNodeDragStart = useCallback((_event: any, node: Node) => {
    presenceControllerRef.current?.startDragLock(node.id)
  }, [])

  const onNodeDragStop = useCallback((_event: unknown, _node: Node, draggedNodes: Node[]) => {
    presenceControllerRef.current?.stopDragLock()
    // A node dropped inside a group frame joins it; one dragged out leaves.
    if (!allowDocumentMutation) return
    const latest = getNodes() as unknown as GroupableNode[]
    const changes = (draggedNodes ?? [])
      .map((dragged) => {
        const current = latest.find((candidate) => candidate.id === dragged.id)
        return current ? planDrop(current, latest) : null
      })
      .filter((change): change is NonNullable<typeof change> => change !== null)
    if (changes.length === 0) return
    commands.batch(({ patchNode }) => {
      for (const change of changes) patchNode(change.id, { parentId: change.parentId, position: change.position } as never)
    })
  }, [allowDocumentMutation, commands, getNodes])

  const lastCursorPublishAtRef = useRef(0)
  const hasVisiblePeersRef = useRef(false)
  hasVisiblePeersRef.current = visiblePresence.length > 0

  const handlePresencePointerMove = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    // Skip expensive screenToFlowPosition (forces getBoundingClientRect reflow)
    // when working solo, and cap remote cursor broadcasts to ~30fps.
    if (!hasVisiblePeersRef.current) return
    const now = performance.now()
    if (now - lastCursorPublishAtRef.current < 32) return
    lastCursorPublishAtRef.current = now
    presenceControllerRef.current?.publishCursor(
      screenToFlowPosition({ x: event.clientX, y: event.clientY }),
    )
  }, [screenToFlowPosition])

  const handlePresencePointerLeave = useCallback(() => {
    presenceControllerRef.current?.publishCursor(null)
  }, [])

  // Memoize the scene-filtered nodes/edges so they don't get a fresh
  // array reference on every unrelated re-render (which would force
  // React Flow to re-diff the whole graph each time).
  const sceneNodes = useMemo(() => {
    const selectedIds = new Set(selectedNodeIds)
    const nodesById = new Map((nodes as Node[]).map((node) => [node.id, node as unknown as GroupableNode]))
    // React Flow needs a group frame before its members in the array.
    return parentsFirst(nodes as Node[]).map((rawNode) => {
      if (rawNode.type === 'comment' && !showResolvedComments && (rawNode.data as Record<string, unknown> | undefined)?.resolved === true) {
        return rawNode.hidden ? rawNode : { ...rawNode, hidden: true }
      }
      const dragPosition = dragOverlay.get(rawNode.id)
      const documentNode = withMeasurements(rawNode, measuredSizesRef.current, measuredNodeCacheRef.current, Boolean(dragPosition))
      const node = dragPosition ? { ...documentNode, position: dragPosition } : documentNode
      const selected = selectedIds.has(node.id)
      // User-applied lock (node.data.locked, toggled from that node's own
      // toolbar) vs. a remote collaborator's transient drag/edit lock
      // (lockedNodeIds, from presence) are different things and get
      // different treatment. Remote lock blocks everything — you don't own
      // it right now. A user's own lock only guards against accidental
      // moves/edits: it stays selectable and clickable (otherwise there'd
      // be no way to reach the toolbar's Unlock button) and still
      // deletable from that toolbar — just not draggable, and not
      // removable by an errant Delete-key press while merely browsing.
      // A locked group frame locks every member too.
      const manuallyLocked = Boolean((node.data as Record<string, unknown> | undefined)?.locked)
        || isLockedByGroup(node as unknown as GroupableNode, nodesById)
      if (!lockedNodeIds.has(node.id) && !manuallyLocked && Boolean(node.selected) === selected) {
        return node
      }
      const nextNode = Boolean(node.selected) === selected ? node : { ...node, selected }
      if (lockedNodeIds.has(node.id)) {
        return {
          ...nextNode,
          draggable: false,
          selectable: false,
          connectable: false,
          deletable: false,
          // React Flow-level interaction and every nested toolbar/control are
          // blocked for a remote owner. Realtime document updates still render.
          style: { ...node.style, pointerEvents: 'none' as const },
          className: `${node.className ?? ''} ring-2 ring-amber-400/70 ring-offset-1 ring-offset-[#080A0C]`,
        }
      }
      if (manuallyLocked) {
        return {
          ...nextNode,
          draggable: false,
          deletable: false,
          className: `${node.className ?? ''} ring-2 ring-slate-400/50 ring-offset-1 ring-offset-[#080A0C]`,
        }
      }
      return nextNode
    })
  }, [dragOverlay, lockedNodeIds, nodes, selectedNodeIds, showResolvedComments])
  const selectedSceneNodeIds = useMemo(
    () => sceneNodes.filter(node => node.selected).map(node => node.id),
    [sceneNodes],
  )
  const settingsNode = useMemo(() => {
    if (!settingsNodeId) return null
    const node = sceneNodes.find(item => item.id === settingsNodeId)
    if (!node || (node.type !== 'imageGen' && node.type !== 'videoGen')) return null
    return { id: node.id, type: node.type, data: node.data as Record<string, unknown> }
  }, [sceneNodes, settingsNodeId])
  selectedSceneNodeIdsRef.current = selectedSceneNodeIds

  useEffect(() => {
    presenceControllerRef.current?.publishSelection(selectedSceneNodeIds)
  }, [selectedSceneNodeIds])

  useEffect(() => {
    const syncEditingPresence = (target: EventTarget | null) => {
      const snapshot = createLocalPresenceSnapshot(selectedSceneNodeIdsRef.current, target)
      presenceControllerRef.current?.publishEditing(snapshot.editing?.nodeId ?? null)
    }

    const handleFocusIn = (event: FocusEvent) => {
      syncEditingPresence(event.target)
    }
    const handleFocusOut = () => {
      window.setTimeout(() => {
        syncEditingPresence(document.activeElement)
      }, 0)
    }

    document.addEventListener('focusin', handleFocusIn)
    document.addEventListener('focusout', handleFocusOut)

    return () => {
      document.removeEventListener('focusin', handleFocusIn)
      document.removeEventListener('focusout', handleFocusOut)
    }
  }, [])

  const sceneEdges = useMemo(() => {
    const sceneNodeIds = new Set(sceneNodes.map(n => n.id))
    return (edges as Edge[]).filter(e => sceneNodeIds.has(e.source) && sceneNodeIds.has(e.target))
  }, [edges, sceneNodes])
  const styledSceneEdges = useMemo(() => {
    const selectedNodeIds = new Set(sceneNodes.filter(n => n.selected).map(n => n.id))
    // Decide active-ness once, here, and pass the totals down. Previously every
    // cord called getEdges() and re-filtered all edges on each render to work
    // out the active count and whether idle animation was allowed — O(edges)
    // per edge = O(edges²) on every selection change. Computing it once and
    // handing each cord the numbers it needs removes that quadratic scan.
    const activeFlags = sceneEdges.map(
      e => selectedNodeIds.has(e.source) || selectedNodeIds.has(e.target),
    )
    // A media cord whose source holds no image/video yet delivers nothing to the
    // target. Flag it so the cord renders as "not connected" instead of looking
    // identical to a live one — that ambiguity let references be silently
    // dropped. Prompt/text cords are exempt (they carry text, not media).
    const nodeById = new Map(sceneNodes.map(n => [n.id, n]))
    const emptyFlags = sceneEdges.map(e => {
      const isMediaCord =
        (e.sourceHandle && /image-out|video-out|audio-out/.test(e.sourceHandle)) ||
        (e.targetHandle && /image-in|video-in|reference-in|end-frame-in/.test(e.targetHandle))
      if (!isMediaCord) return false
      return nodeHasNoMedia(nodeById.get(e.source)?.data as Record<string, unknown>)
    })
    const activeCount = activeFlags.reduce((n, a) => (a ? n + 1 : n), 0)
    const edgeCount = sceneEdges.length
    return sceneEdges.map((edge, i) => ({
      ...edge,
      // Force the braided-cord edge component. Saved/loaded edges and edges
      // from onConnect don't carry a type, so without this they'd fall back
      // to React Flow's built-in line (which goes dashed when animated).
      type: 'scissors',
      // The cord runs its own hover/active animation; don't use React Flow's
      // `animated` (that's what produced the dashed look). Pass the active
      // state + animation preference + canvas-wide counts through data so the
      // cord can decide whether (and how) to animate without scanning edges.
      animated: false,
      data: {
        ...(edge.data || {}),
        active: activeFlags[i],
        empty: emptyFlags[i],
        animMode: connectorAnim,
        activeCount,
        edgeCount,
      },
      style: EDGE_STYLE,
    }))
  }, [sceneNodes, sceneEdges, connectorAnim])

  const handleFollowGuest = useCallback((peer: RemotePresencePeer) => {
    const target = resolveFollowTarget(peer, allNodes as Node[])
    if (!target.sceneId || !scenes.some((scene) => scene.id === target.sceneId)) {
      return
    }

    commands.switchScene(target.sceneId)
    if (target.point) {
      setCenter(target.point.x, target.point.y, { zoom: getViewport().zoom, duration: 300 })
    }
  }, [allNodes, commands, getViewport, scenes, setCenter])

  const handleRecenter = useCallback(() => {
    fitView({ duration: 300, padding: 0.2 })
  }, [fitView])

  const collaborationValue = useMemo(
    () => ({
      ...realtime,
      commands,
      undo,
      redo,
    }),
    [realtime, commands, undo, redo],
  )

  const flowStyle = useMemo(
    () => ({
      background: 'var(--canvas, #f5f5f7)',
      cursor: !allowDocumentMutation
        ? 'default'
        : activeTool === 'hand'
          ? 'grab'
          : activeTool === 'cut' || activeTool === 'pen' || PLACEMENT_TOOLS[activeTool]
            ? 'crosshair'
            : activeTool === 'eraser'
              ? 'cell'
              : 'default',
    }),
    [activeTool, allowDocumentMutation],
  )

  const handleNodeClick = useCallback((_event: React.MouseEvent, node: Node) => {
    presenceControllerRef.current?.startDragLock(node.id)
  }, [])

  const handlePaneClick = useCallback((event: React.MouseEvent) => {
    const placement = PLACEMENT_TOOLS[activeTool]
    if (placement) {
      if (allowDocumentMutation && currentUser) {
        const position = screenToFlowPosition({ x: event.clientX - placement.offset.x, y: event.clientY - placement.offset.y })
        commands.createNode(makeNode(placement.type, position, placement.label, activeSceneId, { createdBy: currentUser.id, ...placement.data?.() }))
      }
      setActiveTool('select')
      return
    }
    presenceControllerRef.current?.stopDragLock()
    setSettingsNodeId(null)
    setSelectedNodeIds([])
  }, [activeSceneId, activeTool, allowDocumentMutation, commands, currentUser, screenToFlowPosition])

  const handleEdgeClick = useCallback((_e: React.MouseEvent, edge: Edge) => {
    if (allowDocumentMutation && activeTool === 'cut') {
      commands.deleteEdge(edge.id)
    }
  }, [activeTool, allowDocumentMutation, commands])

  const handleToggleResolvedComments = useCallback(() => {
    setShowResolvedComments(v => !v)
  }, [])

  const handleBottomAssetAction = useCallback((action: string) => {
    window.dispatchEvent(new CustomEvent('spite:bottom-toolbar-action', { detail: action }))
  }, [])

  return (
    <CanvasCollaborationProvider value={collaborationValue}>
      <div className="spite-canvas-shell flex flex-col h-dvh bg-[#f5f5f7] overflow-hidden">
      {/* Covers the canvas until its content has synced from the server. */}
      <CanvasLoadingScreen ready={realtime.initialSyncComplete} />
      <GenerationGalleryHost nodes={allNodes as Array<{ id: string; data?: unknown }>} />
      <OnboardingTour surface="canvas" />
      {/* Auto-remove any persisted legacy note nodes on sync/hydration */}
      <LegacyNoteCleanup />
      {/* Top toolbar */}
      <CanvasToolbar
        projectName={projectName}
        onProjectNameChange={handleProjectNameChange}
        persistenceStatus={persistenceStatus}
        projectId={projectId}
        readOnly={readOnly}
        jobsPanelOpen={jobsPanelOpen}
        onToggleJobsPanel={() => { setChatOpen(false); setJobsPanelOpen(v => !v) }}
        activeJobCount={activeJobCount}
        guests={visiblePresence}
        onFollowGuest={handleFollowGuest}
      >
        <SceneTimeline
          scenes={scenesWithShots}
          activeSceneId={activeSceneId}
          onSceneChange={(sceneId) => {
            if (!allowDocumentMutation) return
            commands.switchScene(sceneId)
            setSelectedNodeIds([])
          }}
          onAddScene={handleAddScene}
          onDeleteScene={handleDeleteScene}
          onShotClick={handleShotClick}
          projectName={projectName}
        />
      </CanvasToolbar>

      {/* Right-side jobs panel — fixed position, doesn't capture canvas
          clicks so the user can pan/zoom/edit while it stays open. */}
      <JobsPanel open={jobsPanelOpen} onClose={() => setJobsPanelOpen(false)} />
      <ChatPanel
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        messages={chat.messages}
        selfId={currentUser?.id ?? null}
        canSend={chat.canSend}
        readOnly={readOnly}
        muted={chat.muted}
        onToggleMuted={chat.toggleMuted}
        onSend={chat.send}
        onDelete={chat.remove}
      />

      <div
        {...(activeTool === 'eraser' ? { [ERASER_ATTRIBUTE]: '' } : {})}
        className="flex-1 relative"
        ref={flowRef}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onDragLeave={handleDragLeave}
        onMouseMove={handlePresencePointerMove}
        onMouseLeave={handlePresencePointerLeave}
      >
        {isDragOver && (
          <div className="absolute inset-0 z-50 pointer-events-none flex items-center justify-center border-2 border-dashed border-accent/60 bg-accent/5 rounded-lg">
            <div className="flex flex-col items-center gap-2 text-accent/80">
              <svg width="40" height="40" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 16v-8m0 0-3 3m3-3 3 3M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
              <span className="text-sm font-mono">Drop to add to canvas</span>
            </div>
          </div>
        )}
        <GenerationSettingsPanel
          node={settingsNode}
          onClose={() => setSettingsNodeId(null)}
          onPatch={(nodeId, patch) => commands.patchNodeData(nodeId, patch)}
        />

        {/* Filter nodes and edges to show only active scene */}
        {(() => {
          // Note: these computations are wrapped in useMemo above this JSX
          // would be ideal, but the IIFE is fine if we limit allocations.
          // ReactFlow itself does heavy diffing internally; what matters
          // more is that the per-node React.memo blocks unrelated re-renders.
          return (
            <ReactFlow
              nodes={sceneNodes}
              edges={styledSceneEdges}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onReconnect={onReconnect}
              onReconnectStart={onReconnectStart}
              onReconnectEnd={onReconnectEnd}
              onConnectStart={onConnectStart}
              onConnectEnd={onConnectEnd}
              edgesReconnectable={allowDocumentMutation && activeTool === 'select'}
              nodesDraggable={allowDocumentMutation && activeTool === 'select'}
              nodesConnectable={allowDocumentMutation && activeTool === 'select'}
              isValidConnection={isValidConnection}
              onNodeDragStart={onNodeDragStart}
              onNodeDragStop={onNodeDragStop}
              onNodeClick={handleNodeClick}
              onPaneClick={handlePaneClick}
              onEdgeClick={handleEdgeClick}
              nodeTypes={NODE_TYPES}
              onContextMenu={onContextMenu}
              // Box selection only with the cursor tool, so the eraser can
              // sweep across strokes.
              selectionOnDrag={activeTool === 'select'}
              selectionMode={SelectionMode.Partial}
              panOnDrag={activeTool === 'hand' ? true : PAN_ON_DRAG_BUTTONS}
              panOnScroll
              panOnScrollMode={PanOnScrollMode.Free}
              zoomOnScroll={false}
              zoomOnPinch
              minZoom={MIN_CANVAS_ZOOM}
              maxZoom={MAX_CANVAS_ZOOM}
              className="spite-react-flow"
              style={flowStyle}
              proOptions={PRO_OPTIONS}
              // Keep nodes mounted while they are off-screen. Generator polling,
              // upload completion, and mention-editor state live in the node
              // components; viewport culling unmounted them and lost those tasks.
              edgeTypes={EDGE_TYPES}
              defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
            >
              <Background
                variant={BackgroundVariant.Dots}
                gap={24}
                size={2.4}
                color="var(--canvas-dot, #c4c4ce)"
              />

              {minimapOpen && (
                <MiniMap
                  style={MINIMAP_STYLE}
                  maskColor="rgba(24,24,27,0.07)"
                  nodeColor="rgba(113,113,122,0.45)"
                  position="bottom-right"
                  className="!hidden md:!block !bottom-14 !right-4"
                />
              )}
            </ReactFlow>
          )
        })()}

        <RealtimePresenceOverlay
          peers={visiblePresence}
          nodes={sceneNodes}
        />
        {activeTool === 'pen' && !readOnly ? (
          <PenOverlay
            color={pen.color}
            strokeWidth={pen.width}
            onStroke={(stroke) => {
              const node = makeNode('drawing', stroke.position, 'Drawing', activeSceneId, {
                createdBy: currentUser?.id,
                width: stroke.width,
                height: stroke.height,
                path: stroke.path,
                color: stroke.color,
                strokeWidth: stroke.strokeWidth,
              })
              // Only the stroke itself takes clicks; empty space inside its
              // box passes through to whatever is underneath.
              commands.createNode({ ...node, style: { pointerEvents: 'none' } } as never)
            }}
          />
        ) : null}
        {(activeTool === 'pen' || activeTool === 'eraser') && !readOnly ? (
          <div className="pointer-events-none absolute bottom-[78px] left-1/2 z-30 max-w-[calc(100vw-1rem)] -translate-x-1/2">
            <div className="dock-popover-enter pointer-events-auto flex flex-wrap items-center justify-center gap-1.5 sm:flex-nowrap sm:gap-2 rounded-[14px] border border-zinc-800 bg-[#1c1c1e]/95 px-2.5 sm:px-3 py-1.5 shadow-[0_8px_28px_rgba(0,0,0,0.45)]" aria-label="Pen settings">
              {PEN_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  onClick={() => {
                    choosePen({ color })
                    setActiveTool('pen')
                  }}
                  aria-label={`Pen color ${color}`}
                  aria-pressed={activeTool === 'pen' && pen.color === color}
                  className={`h-5 w-5 rounded-full border transition-transform hover:scale-110 ${activeTool === 'pen' && pen.color === color ? 'border-white ring-2 ring-white/40 scale-105' : 'border-black/40'}`}
                  style={{ background: color }}
                />
              ))}
              <div className="mx-1 h-4 w-px bg-zinc-700" />
              {PEN_WIDTHS.map((width) => (
                <button
                  key={width}
                  type="button"
                  onClick={() => {
                    choosePen({ width })
                    setActiveTool('pen')
                  }}
                  aria-label={`Pen width ${width}`}
                  aria-pressed={activeTool === 'pen' && pen.width === width}
                  className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors ${activeTool === 'pen' && pen.width === width ? 'bg-zinc-700/80' : 'hover:bg-zinc-800'}`}
                >
                  <span className="rounded-full bg-zinc-200" style={{ width: width + 2, height: width + 2 }} />
                </button>
              ))}
              <div className="mx-1 h-4 w-px bg-zinc-700" />
              <button
                type="button"
                onClick={() => setActiveTool(activeTool === 'eraser' ? 'pen' : 'eraser')}
                aria-label={activeTool === 'eraser' ? 'Switch to pen' : 'Switch to eraser'}
                aria-pressed={activeTool === 'eraser'}
                title={activeTool === 'eraser' ? 'Back to Draw (P)' : 'Eraser (E)'}
                className={`flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors ${activeTool === 'eraser' ? 'bg-zinc-200 text-zinc-950' : 'text-zinc-300 hover:bg-zinc-800 hover:text-white'}`}
              >
                {activeTool === 'eraser' ? <PencilIcon size={12} strokeWidth={2} /> : <EraserIcon size={12} strokeWidth={2} />}
                <span>{activeTool === 'eraser' ? 'Draw' : 'Eraser'}</span>
              </button>
            </div>
          </div>
        ) : null}
        <CursorChatInput
          enabled={!readOnly}
          participantId={localParticipantId}
          onPublish={(state) => presenceControllerRef.current?.publishCursorChat(state)}
        />

        {/* Asset/history panels remain mounted; their former left toolbar is hidden
            and all actions are now driven by the bottom toolbar. */}
        <LeftToolbar
          assets={assets}
          onAssetsChange={setAssets}
          onSelectAsset={handleSelectAsset}
          projectId={projectId}
          showHistory={showHistory}
          onShowHistoryChange={setShowHistory}
        />

        {/* Minimap toggle when closed */}
        {!minimapOpen && (
          <button
            onClick={() => setMinimapOpen(true)}
            className="hidden md:flex absolute bottom-14 right-4 z-20 glass items-center justify-center w-8 h-8 rounded-[10px] text-muted-foreground hover:text-foreground transition-colors"
            title="Show minimap"
          >
            <MapIcon size={15} strokeWidth={1.75} />
          </button>
        )}

        {/* Close minimap button */}
        {minimapOpen && (
          <button
            onClick={() => setMinimapOpen(false)}
            className="hidden md:flex absolute bottom-[118px] right-4 z-20 glass items-center justify-center w-5 h-5 rounded text-muted-foreground hover:text-foreground transition-colors"
            title="Hide minimap"
          >
            <CloseIcon size={11} strokeWidth={2} />
          </button>
        )}

        <ViewportPersistor projectId={projectId} />
        {(() => {
          // Selection actions: group 2+ nodes, or ungroup selected frames.
          if (readOnly || activeTool !== 'select') return null
          const selected = sceneNodes.filter((node) => node.selected)
          const frames = selected.filter((node) => node.type === GROUP_TYPE)
          const groupable = selected.filter((node) => node.type !== GROUP_TYPE)
          if (groupable.length < 2 && frames.length === 0) return null
          return (
            <div className="pointer-events-none absolute bottom-[76px] left-1/2 z-30 -translate-x-1/2">
              <div className="pointer-events-auto flex items-center gap-1 rounded-xl border border-white/[0.1] bg-[#12141c]/95 p-1 shadow-xl backdrop-blur-xl">
                {groupable.length >= 2 ? (
                  <button
                    type="button"
                    onClick={() => {
                      const frameId = groupNodesWithCommands(commands, allNodes, groupable.map((node) => node.id))
                      if (frameId) setSelectedNodeIds([frameId])
                    }}
                    className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/[0.08]"
                    title="Group selection (Ctrl+G)"
                  >
                    Group {groupable.length} nodes
                  </button>
                ) : null}
                {frames.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => ungroupNodesWithCommands(commands, allNodes, frames.map((node) => node.id))}
                    className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/[0.08]"
                    title="Ungroup (Ctrl+Shift+G)"
                  >
                    Ungroup
                  </button>
                ) : null}
              </div>
            </div>
          )
        })()}
        <BottomBar
          page={scenes.findIndex(s => s.id === activeSceneId) + 1}
          onRecenter={handleRecenter}
          onTidyLayout={!readOnly ? () => handleTidyLayout(false) : undefined}
          activeTool={activeTool}
          onSetTool={setActiveTool}
          showResolvedComments={showResolvedComments}
          onToggleResolvedComments={handleToggleResolvedComments}
          onAddNode={addNode}
          onAssetAction={handleBottomAssetAction}
          onUndo={undo}
          onRedo={redo}
          canUndo={!readOnly}
          canRedo={!readOnly}
        />
      </div>

      {/* Context menu backdrop + menu */}
      {contextMenu && (
        <>
          <div 
            className="pointer-events-none fixed inset-0 z-40"
            onClick={(e) => {
              e.stopPropagation()
              setContextMenu(null)
            }}
          />
          <AddNodeMenu
            x={contextMenu.x}
            y={contextMenu.y}
 onSelect={(item) => {
  // Special handling for Assets - open history panel instead of adding node
  if (item.id === 'assets') {
    setShowHistory(true)
    setContextMenu(null)
    return
  }
  // Pass any menu-supplied preset (e.g. Upscaler → topaz-video-upscale) as
  // initial node data so the new node starts on the right model.
  const initialData = item.defaultModelId ? { modelId: item.defaultModelId } : undefined
  addNode(item.nodeType, contextMenu.flowPos, initialData)
  setContextMenu(null)
  }}
            onClose={() => setContextMenu(null)}
          />
        </>
      )}

      {/* Drag-off-a-handle-onto-empty-canvas menu: pick what the dropped
          edge should connect to. Only offers node types the source handle
          can actually wire into (see targetHandleFor). */}
      {pendingConnection && (() => {
        const canImage = targetHandleFor(pendingConnection.sourceHandleId, 'imageGen') !== null
        const canVideo = targetHandleFor(pendingConnection.sourceHandleId, 'videoGen') !== null
        return (
          <>
            <div
              className="pointer-events-none fixed inset-0 z-40"
              onClick={(e) => {
                e.stopPropagation()
                setPendingConnection(null)
              }}
            />
            <div
              className="fixed z-50 flex flex-col gap-0.5 rounded-xl border border-white/10 bg-[#12141c]/98 p-1 shadow-2xl backdrop-blur-xl"
              style={{
                left: typeof window !== 'undefined' ? Math.max(96, Math.min(pendingConnection.x, window.innerWidth - 96)) : pendingConnection.x,
                top: typeof window !== 'undefined' ? Math.max(56, Math.min(pendingConnection.y, window.innerHeight - 120)) : pendingConnection.y,
                transform: 'translate(-50%, 8px)',
              }}
            >
              {canImage && (
                <button
                  onClick={() => handleCreateFromDrop('imageGen')}
                  className="flex items-center gap-2 rounded-lg px-3 py-2 text-left text-[12px] text-slate-200 hover:bg-white/[0.08]"
                >
                  <ImageSquare size={15} className="text-cyan-400" />
                  Image Generator
                </button>
              )}
              {canVideo && (
                <button
                  onClick={() => handleCreateFromDrop('videoGen')}
                  className="flex items-center gap-2 rounded-lg px-3 py-2 text-left text-[12px] text-slate-200 hover:bg-white/[0.08]"
                >
                  <FilmSlate size={15} className="text-indigo-400" />
                  Video Generator
                </button>
              )}
            </div>
          </>
        )
      })()}
      </div>
    </CanvasCollaborationProvider>
  )
}

export function CanvasWorkspace({ projectId }: { projectId: string }) {
  return (
    <ReactFlowProvider>
      <CanvasInner projectId={projectId} />
    </ReactFlowProvider>
  )
}
