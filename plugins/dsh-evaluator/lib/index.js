import { createService, EvaluationError } from './service.js'
import { createSettings, publicConfig } from './settings.js'
import { createController } from './controller.js'

const MAX_BODY = 16 * 1024

function send(res, status, data) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(data))
}

async function readJson(req) {
  if (Number(req.headers?.['content-length']) > MAX_BODY) {
    throw Object.assign(new Error('body too large'), { status: 413 })
  }
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk)
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 })
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value
  } catch {
    throw Object.assign(new Error('invalid json'), { status: 400 })
  }
}

export default {
  name: 'dsh-evaluator',

  apply(root) {
    root.inject(['sessions', 'credentials', 'webServer'], ctx => {
      const settings = createSettings(ctx.credentials)
      const service = createService()
      let catalog
      const lifetime = new AbortController()
      const controller = createController({
        sessions: ctx.sessions,
        getConfig: settings.read,
        evaluate: service.evaluate,
      })

      const offEvent = ctx.on('session/event', (session, event) => {
        try {
          controller.onEvent(session, event)
        } catch {}
      })

      let disposed = false
      const dispose = () => {
        if (disposed) return
        disposed = true
        lifetime.abort()
        try { if (typeof offEvent === 'function') offEvent() } catch {}
        try { controller.dispose() } catch {}
      }

      const offRoute = ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-evaluator/api',
        auth: 'required',
        handler: async (req, res, peer) => {
          let abort
          try {
            if (peer?.principal?.kind !== 'owner') {
              return send(res, 403, { error: '无权访问。' })
            }
            if (req.method !== 'POST') {
              res.setHeader('allow', 'POST')
              return send(res, 405, { error: '仅支持 POST 请求。' })
            }
            const headers = req.headers || {}
            if ((headers['x-dsh-evaluator'] ?? headers['X-Dsh-Evaluator']) !== '1') {
              return send(res, 403, { error: '请求未获允许。' })
            }
            const contentType = headers['content-type'] || ''
            if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
              return send(res, 415, { error: '请求格式无效。' })
            }

            abort = new AbortController()
            const cancel = () => abort.abort()
            req.once?.('aborted', cancel)
            res.once?.('close', cancel)

            const { action, ...input } = await readJson(req)
            if (disposed || abort.signal.aborted) return
            switch (action) {
              case 'status':
              case 'save': {
                const config = action === 'save' ? await settings.save(input, catalog) : await settings.read()
                if (action === 'save') controller.reset()
                return send(res, 200, {
                  config: publicConfig(config),
                  tasks: await controller.list(),
                })
              }
              case 'discover': {
                const config = await settings.connection(input)
                const signal = AbortSignal.any([abort.signal, lifetime.signal])
                const discovered = await service.discover(config, signal)
                catalog = { baseUrl: config.baseUrl, models: discovered.models }
                return send(res, 200, discovered)
              }
              case 'evaluate': {
                if (typeof input.sessionId !== 'string' ||
                    !Number.isSafeInteger(input.turn) || input.turn < 0) {
                  return send(res, 400, { error: '评估参数无效。' })
                }
                const result = await controller.run(input.sessionId, input.turn)
                if (!result) return send(res, 409, { error: '配置发生变化，请重新评估。' })
                return send(res, 200, result)
              }
              default:
                return send(res, 400, { error: '操作无效。' })
            }
          } catch (error) {
            if (res.writableEnded) return
            if (error instanceof EvaluationError) return send(res, 422, { error: error.message })
            if (error?.status === 413) return send(res, 413, { error: '请求内容过大。' })
            if (error?.status === 400) return send(res, 400, { error: '请求内容无效。' })
            send(res, 500, { error: '处理请求时发生错误。' })
          } finally {
            if (abort) abort.abort()
          }
        },
      })

      ctx.effect(() => () => {
        try { if (typeof offRoute === 'function') offRoute() } finally { dispose() }
      })
    })
  },
}
