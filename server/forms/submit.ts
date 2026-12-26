import { HTTPError } from 'nitro/h3'
import * as v from 'valibot'
import { defineForm } from 'vite-hub/forms'
import { log } from '../lib/log.ts'

// Defer loading `submit.ts` (and `tldts`'s Public Suffix List) until the form is actually submitted.
const LazySubmitSchema = v.objectAsync({
  url: v.pipeAsync(
    v.string(),
    v.trim(),
    v.nonEmpty('enter a domain or url first'),
    v.maxLength(512, 'url too long'),
    v.rawTransformAsync(async ({ dataset, addIssue, NEVER }) => {
      const { parseSubmitUrl } = await import('../lib/submit.ts')
      const parsed = parseSubmitUrl(dataset.value)
      if ('error' in parsed) {
        addIssue({ message: parsed.error })
        return NEVER
      }
      return parsed.domain
    }),
  ),
})

export default defineForm({
  schema: LazySubmitSchema,
  onSubmit: async ({ data }) => {
    try {
      const { queueProject } = await import('../lib/submit.ts')
      return await queueProject(data.url, 'form')
    }
    catch (error) {
      log.error('[submit] could not queue', error)
      throw new HTTPError({ status: 502, message: 'Could not queue the project.' })
    }
  },
})
