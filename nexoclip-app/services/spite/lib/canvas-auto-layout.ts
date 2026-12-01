import type { Edge, Node } from '@xyflow/react'

export interface NodeBox {
  width: number
  height: number
}

function ratioMultiplier(aspectRatio: unknown): number {
  const raw = String(aspectRatio || '').trim()
  const m = raw.match(/^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/)
  if (!m) return 9 / 16 // default 16:9 landscape height/width
  const w = Number(m[1])
  const h = Number(m[2])
  if (!(w > 0 && h > 0)) return 9 / 16
  return Math.min(2.2, Math.max(0.42, h / w))
}

export function estimateCanvasNodeBox(node: Pick<Node, 'type' | 'data'> & { measured?: { width?: number; height?: number } }): NodeBox {
  const data = (node.data || {}) as Record<string, unknown>
  const measuredW = Number(node.measured?.width)
  const measuredH = Number(node.measured?.height)
  const dataW = Number(data.width)
  const dataH = Number(data.height)

  if (node.type === 'stickyNote') {
    return {
      width: measuredW > 120 ? measuredW : dataW > 120 ? dataW : 676,
      height: measuredH > 90 ? measuredH : dataH > 90 ? dataH : 260,
    }
  }
  if (node.type === 'reference') {
    return {
      width: measuredW > 160 ? measuredW : dataW > 160 ? dataW : 320,
      height: measuredH > 110 ? measuredH : dataH > 110 ? dataH : 228,
    }
  }
  if (node.type === 'prompt') {
    return {
      width: measuredW > 240 ? measuredW : dataW > 240 ? dataW : 460,
      height: measuredH > 150 ? measuredH : dataH > 150 ? dataH : 420,
    }
  }
  if (node.type === 'videoGen' || node.type === 'imageGen') {
    const w = measuredW > 260 ? measuredW : dataW > 260 ? dataW : 360
    const mediaH = Math.round(w * ratioMultiplier(data.aspectRatio || (node.type === 'videoGen' ? '9:16' : '16:9')))
    const estimatedH = mediaH + 138
    return {
      width: w,
      height: measuredH > 220 ? Math.max(measuredH, estimatedH - 60) : dataH > 220 ? dataH : estimatedH,
    }
  }
  return {
    width: measuredW > 120 ? measuredW : dataW > 120 ? dataW : 340,
    height: measuredH > 90 ? measuredH : dataH > 90 ? dataH : 240,
  }
}

function partSortOrder(node: Node, fallbackIdx: number): number {
  const label = String((node.data as Record<string, unknown>)?.label || '')
  const partMatch = label.match(/\b(?:part|shot|segment|clip)\s*(\d+)\b/i)
  if (partMatch) return Number(partMatch[1]) * 1000
  const hashMatch = label.match(/#(\d+)\b/)
  if (hashMatch) return 100_000 + Number(hashMatch[1]) * 100
  return 200_000 + Math.round((node.position?.y || 0)) + fallbackIdx
}

/**
 * Computes a clean, non-overlapping 3-Zone Studio Grid layout for any Canvas scene:
 *   Zone 1 (Left, x = 120, 676px wide):
 *     - Full-width Brief StickyNote(s) at the top
 *     - 2-column Reference Sheet gallery below (320px + 36px gap + 320px = 676px)
 *   Zone 2 (Center, x = 906, 460px wide):
 *     - Prompt nodes aligned horizontally with their target Generator node
 *   Zone 3 (Right, x = 1450, 360px+ wide):
 *     - Video / Image Generator nodes (+ any downstream chained nodes at x = 1894)
 *     - Row spacing adapts to exact 9:16 / 16:9 / 1:1 height so tall 9:16 videos NEVER overlap!
 */
export function computeTidyBoardLayout(
  nodesInput: Node[],
  edgesInput: Edge[],
  options: { originX?: number; originY?: number } = {},
): Array<{ id: string; position: { x: number; y: number }; width?: number }> {
  const originX = options.originX ?? 120
  const originY = options.originY ?? 120
  const refColGap = 36
  const refRowGap = 36
  const zoneGap = 110
  const wireGap = 84
  const prodRowGap = 68

  // Leave grouped children & freehand drawings untouched relative to their group/stroke
  const movable = nodesInput.filter((n) => !n.parentId && n.type !== 'drawing' && n.type !== 'groupFrame')
  if (!movable.length) return []

  const stickyNodes = movable.filter((n) => n.type === 'stickyNote')
  const refNodes = movable.filter((n) => n.type === 'reference')
  const promptNodes = movable
    .filter((n) => n.type === 'prompt')
    .sort((a, b) => partSortOrder(a, 0) - partSortOrder(b, 0))
  const genNodes = movable
    .filter((n) => n.type === 'videoGen' || n.type === 'imageGen' || n.type === 'compress')
    .sort((a, b) => partSortOrder(a, 0) - partSortOrder(b, 0))
  const otherNodes = movable.filter(
    (n) => !['stickyNote', 'reference', 'prompt', 'videoGen', 'imageGen', 'compress'].includes(String(n.type || '')),
  )

  const patches: Array<{ id: string; position: { x: number; y: number }; width?: number }> = []

  // --- ZONE 1: Sticky Briefs + 2-Column Reference Asset Gallery ---
  const hasLeftZone = stickyNodes.length > 0 || refNodes.length > 0
  const leftZoneWidth = 320 * 2 + refColGap // 676px
  let leftCursorY = originY

  for (const note of stickyNodes) {
    const box = estimateCanvasNodeBox(note)
    const targetWidth = refNodes.length > 1 ? leftZoneWidth : Math.max(360, Math.min(box.width, leftZoneWidth))
    patches.push({
      id: note.id,
      position: { x: originX, y: leftCursorY },
      width: targetWidth,
    })
    leftCursorY += box.height + 44
  }

  for (let i = 0; i < refNodes.length; i += 2) {
    const leftCard = refNodes[i]
    const rightCard = refNodes[i + 1]
    const leftBox = estimateCanvasNodeBox(leftCard)
    patches.push({
      id: leftCard.id,
      position: { x: originX, y: leftCursorY },
    })
    let rowHeight = leftBox.height
    if (rightCard) {
      const rightBox = estimateCanvasNodeBox(rightCard)
      patches.push({
        id: rightCard.id,
        position: { x: originX + 320 + refColGap, y: leftCursorY },
      })
      rowHeight = Math.max(rowHeight, rightBox.height)
    }
    leftCursorY += rowHeight + refRowGap
  }

  // --- ZONE 2 & ZONE 3: Paired Prompt -> Generator Production Rows ---
  const promptX = hasLeftZone ? originX + leftZoneWidth + zoneGap : originX // 906 when left zone exists
  const genX = promptX + 460 + wireGap // 1450 when left zone exists
  const downstreamX = genX + 360 + wireGap // 1894

  const placedGenIds = new Set<string>()
  const genById = new Map(genNodes.map((g) => [g.id, g]))

  // Map prompt -> connected generator(s) via prompt-out -> prompt-in edges
  const promptTargets = new Map<string, Node[]>()
  for (const edge of edgesInput) {
    if (!edge.source || !edge.target) continue
    const targetGen = genById.get(edge.target)
    if (!targetGen) continue
    if (!promptTargets.has(edge.source)) promptTargets.set(edge.source, [])
    promptTargets.get(edge.source)!.push(targetGen)
  }

  let prodCursorY = originY

  for (const pNode of promptNodes) {
    const pBox = estimateCanvasNodeBox(pNode)
    patches.push({
      id: pNode.id,
      position: { x: promptX, y: prodCursorY },
    })

    const targets = (promptTargets.get(pNode.id) || []).filter((g) => !placedGenIds.has(g.id))
    let maxRowH = pBox.height

    if (targets.length > 0) {
      let subY = prodCursorY
      for (const gNode of targets) {
        placedGenIds.add(gNode.id)
        const gBox = estimateCanvasNodeBox(gNode)
        patches.push({
          id: gNode.id,
          position: { x: genX, y: subY },
        })

        // Place any downstream compress/upscale/chained generator linked directly from gNode
        const downstreamEdges = edgesInput.filter((e) => e.source === gNode.id && genById.has(e.target))
        let dsMaxH = 0
        for (const de of downstreamEdges) {
          const dsNode = genById.get(de.target)!
          if (placedGenIds.has(dsNode.id)) continue
          placedGenIds.add(dsNode.id)
          const dsBox = estimateCanvasNodeBox(dsNode)
          patches.push({
            id: dsNode.id,
            position: { x: downstreamX, y: subY + dsMaxH },
          })
          dsMaxH += dsBox.height + 36
        }

        subY += Math.max(gBox.height, dsMaxH) + 40
      }
      maxRowH = Math.max(maxRowH, subY - prodCursorY - 40)
    }

    prodCursorY += maxRowH + prodRowGap
  }

  // Place any standalone / unpaired generators cleanly below paired rows
  for (const gNode of genNodes) {
    if (placedGenIds.has(gNode.id)) continue
    placedGenIds.add(gNode.id)
    const gBox = estimateCanvasNodeBox(gNode)
    patches.push({
      id: gNode.id,
      position: { x: promptNodes.length > 0 ? genX : promptX, y: prodCursorY },
    })
    prodCursorY += gBox.height + prodRowGap
  }

  // Place any auxiliary nodes (tables, labels, comments) cleanly below Zone 1 or Zone 2
  let auxY = Math.max(leftCursorY, prodCursorY)
  for (const extra of otherNodes) {
    const box = estimateCanvasNodeBox(extra)
    patches.push({
      id: extra.id,
      position: { x: originX, y: auxY },
    })
    auxY += box.height + 40
  }

  return patches
}
