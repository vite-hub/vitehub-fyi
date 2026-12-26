import { HTTPError } from 'nitro/h3'
import { defineForm } from 'vite-hub/forms'
import { queueProject, SubmitSchema } from '../lib/submit.ts'
import { log } from '../lib/log.ts'

export default defineForm({
  schema: SubmitSchema,
  onSubmit: async ({ data }) => {
    try {
      return await queueProject(data.url, 'form')
    }
    catch (error) {
      log.error('[submit] could not queue', error)
      throw new HTTPError({ status: 502, message: 'Could not queue the project.' })
    }
  },
})
