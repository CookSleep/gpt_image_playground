import type { TaskRecord } from '../types'

export interface ImageEditNode {
  /** 任务节点为 task:${task.id}，外部源图节点为 source:${imageId} */
  id: string
  /** 同一步骤的所有输出图，按原顺序去重 */
  imageIds: string[]
  task?: TaskRecord
  referenceImageIds: string[]
  parentId: string | null
  /** 本次编辑选用的父节点输出图 */
  parentImageId: string | null
  children: ImageEditNode[]
}

export interface ImageEditTree {
  root: ImageEditNode
  currentNode: ImageEditNode
  currentImageId: string
  totalNodes: number
  /** 叶子节点数 */
  branchCount: number
  previewThumbImageIds: string[]
}

function getNodePath(nodes: Map<string, ImageEditNode>, target: ImageEditNode) {
  const path: ImageEditNode[] = []
  let node: ImageEditNode | undefined = target
  while (node) {
    path.push(node)
    node = node.parentId ? nodes.get(node.parentId) : undefined
  }
  return path.reverse()
}

export function getImageEditAncestorIds(root: ImageEditNode, targetNodeId: string): Set<string> {
  const nodes = new Map<string, ImageEditNode>()
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()!
    if (node.id === targetNodeId) {
      return new Set(getNodePath(nodes, node).map((item) => item.id))
    }
    nodes.set(node.id, node)
    stack.push(...node.children)
  }
  return new Set()
}

export function getImageEditTree(tasks: readonly TaskRecord[], taskId: string, imageId: string): ImageEditTree | null {
  const sorted = tasks
    .filter((task) => task.status === 'done' && task.outputImages.length > 0)
    .sort((a, b) => a.createdAt - b.createdAt)
  const nodes = new Map<string, ImageEditNode>()
  const outputs = new Map<string, (ImageEditNode & { task: TaskRecord })[]>()

  for (const task of sorted) {
    const inputs = task.inputImageIds ?? []
    const primary = task.maskTargetImageId && inputs.includes(task.maskTargetImageId)
      ? task.maskTargetImageId
      : inputs[0]
    const imageIds = [...new Set(task.outputImages)]
    let parent: ImageEditNode | undefined
    if (primary) {
      // 同图任务可能交错完成，只取提交时已经产出该图的最近一次任务。
      let latest = -Infinity
      for (const candidate of outputs.get(primary) ?? []) {
        const upstream = candidate.task
        const finishedAt = upstream.finishedAt ?? upstream.createdAt
        if (upstream.createdAt < task.createdAt && finishedAt <= task.createdAt && finishedAt >= latest) {
          parent = candidate
          latest = finishedAt
        }
      }

      const id = `source:${primary}`
      parent ??= nodes.get(id)
      if (!parent) {
        parent = { id, imageIds: [primary], referenceImageIds: [], parentId: null, parentImageId: null, children: [] }
        nodes.set(id, parent)
      }
    }

    const node = {
      id: `task:${task.id}`,
      imageIds,
      task,
      referenceImageIds: [...new Set(inputs.filter((id) => id !== primary))],
      parentId: parent?.id ?? null,
      parentImageId: primary ?? null,
      children: [],
    }
    nodes.set(node.id, node)
    parent?.children.push(node)

    for (const id of imageIds) {
      // 内容未变时，后续编辑仍从原图分支。
      if (id === primary) continue
      const candidates = outputs.get(id)
      if (candidates) candidates.push(node)
      else outputs.set(id, [node])
    }
  }

  const currentNode = nodes.get(`task:${taskId}`)
  if (!currentNode?.imageIds.includes(imageId)) return null
  if (!currentNode.parentId && !currentNode.children.length) return null

  const path = getNodePath(nodes, currentNode)
  const root = path[0]
  const preview = new Set([root.imageIds[0]])
  if (path.length > 2 && currentNode.parentImageId) preview.add(currentNode.parentImageId)
  preview.add(imageId)
  for (const child of currentNode.children) {
    if (preview.size >= 3) break
    preview.add(child.imageIds[0])
  }

  let totalNodes = 0
  let branchCount = 0
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()!
    totalNodes++
    if (!node.children.length) branchCount++
    stack.push(...node.children)
  }

  return {
    root,
    currentNode,
    currentImageId: imageId,
    totalNodes,
    branchCount,
    previewThumbImageIds: [...preview],
  }
}
