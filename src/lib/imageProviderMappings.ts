import type { CustomProviderDefinition } from '../types'

export function usesCompatibleImageTaskProtocol(provider: string) {
  return provider === 'openai' || provider === 'xai' || provider === 'bytedance'
}

/** Images 兼容接口的任务 ID 与 /tasks/{task_id} 查询协议 */
export const OPENAI_IMAGE_TASK_PROVIDER: CustomProviderDefinition = {
  id: 'openai',
  name: 'OpenAI Images 异步任务',
  submit: { path: 'images/generations', taskIdPath: 'data.0.task_id' },
  poll: {
    path: 'tasks/{task_id}',
    intervalSeconds: 4,
    statusPath: 'data.status',
    successValues: ['completed'],
    failureValues: ['failed', 'cancelled'],
    errorPath: 'data.error.message',
    result: { imageUrlPaths: ['data.result.images.*.url'] },
  },
}
