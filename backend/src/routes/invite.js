import express from 'express'
import { logger } from '../utils/logger.js'
import { AppError } from '../utils/AppError.js'
import { triggerWebhook, getWebhooks, createWebhook, deleteWebhook, testWebhook } from '../services/webhookService.js'
import { authenticate, requireRole, protectPasswordOperation, requireLDAPGroup } from '../middleware/auth.js'
import { invite, forceReset } from '../services/passwordFlows.js'

export const inviteRouter = express.Router()

inviteRouter.use(authenticate)

// Send password invite to a single user
inviteRouter.post('/send/:username', requireRole('admin', 'password_manager'), async (req, res) => {
  const { username } = req.params
  try {
    const r = await invite({ username, createdBy: req.user?.username })
    if (!r.emailSent) {
      return res.status(502).json({
        success: false,
        username,
        email: r.email ?? null,
        messageId: r.messageId ?? null,
        error: r.error || 'Failed to send password invite',
      })
    }
    res.json({
      success: true,
      username,
      email: r.email,
      messageId: r.messageId,
      message: `Password invite sent to ${r.email}`,
    })
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.status).json({ error: error.message, code: error.code, status: error.status })
    }
    logger.error(`Error sending password invite to ${username}:`, { username, error: error.message, code: error.code })
    res.status(500).json({ error: `Failed to send password invite to ${username}`, code: error.code || 'INTERNAL_ERROR', status: 500 })
  }
})

// Send bulk password invites
// Requires LDAP system_admins group membership
inviteRouter.post('/send-bulk', requireLDAPGroup(), async (req, res) => {
  try {
    const { usernames } = req.body || {}

    if (!usernames || !Array.isArray(usernames)) {
      throw new AppError('VALIDATION_ERROR', 'usernames array is required')
    }

    const results = []

    for (const username of usernames) {
      try {
        const r = await invite({ username, createdBy: req.user?.username })
        results.push({
          username,
          success: !!r.emailSent,
          email: r.email ?? null,
          messageId: r.messageId ?? null,
          error: r.error || null,
        })
      } catch (error) {
        results.push({ username, success: false, email: null, messageId: null, error: error.message })
      }
    }

    const successCount = results.filter(r => r.success).length

    logger.info(`Bulk password invites sent: ${successCount}/${usernames.length}`, { total: usernames.length, success: successCount })

    res.json({
      total: usernames.length,
      successful: successCount,
      failed: usernames.length - successCount,
      results,
    })
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.status).json({ error: error.message, code: error.code, status: error.status })
    }
    logger.error('Error sending bulk password invites:', error)
    res.status(500).json({ error: 'Failed to send bulk password invites', code: 'INTERNAL_ERROR', status: 500 })
  }
})

// Get all webhooks
inviteRouter.get('/webhooks', async (req, res) => {
  try {
    const webhooks = await getWebhooks()
    res.json(webhooks)
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.status).json({ error: error.message, code: error.code, status: error.status })
    }
    logger.error('Error getting webhooks:', error)
    res.status(500).json({ error: 'Failed to get webhooks', code: 'INTERNAL_ERROR', status: 500 })
  }
})

// Create webhook
inviteRouter.post('/webhooks', async (req, res) => {
  try {
    const { name, url, events } = req.body

    if (!name || !url) {
      throw new AppError('VALIDATION_ERROR', 'name and url are required')
    }

    const webhook = await createWebhook(name, url, events || ['password_created'])
    res.json(webhook)
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.status).json({ error: error.message, code: error.code, status: error.status })
    }
    logger.error('Error creating webhook:', error)
    res.status(500).json({ error: 'Failed to create webhook', code: 'INTERNAL_ERROR', status: 500 })
  }
})

// Delete webhook
inviteRouter.delete('/webhooks/:id', async (req, res) => {
  try {
    const { id } = req.params
    await deleteWebhook(id)
    res.json({ success: true })
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.status).json({ error: error.message, code: error.code, status: error.status })
    }
    logger.error('Error deleting webhook:', error)
    res.status(500).json({ error: 'Failed to delete webhook', code: 'INTERNAL_ERROR', status: 500 })
  }
})

// Test webhook
inviteRouter.post('/webhooks/:id/test', async (req, res) => {
  try {
    const { id } = req.params
    const result = await testWebhook(parseInt(id))
    res.json(result)
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.status).json({ error: error.message, code: error.code, status: error.status })
    }
    logger.error('Error testing webhook:', error)
    res.status(500).json({ error: 'Failed to test webhook', code: 'INTERNAL_ERROR', status: 500 })
  }
})

// Trigger password created webhook (called after password is set)
export async function triggerPasswordCreatedWebhook(username, email, services) {
  return triggerWebhook('password_created', {
    username,
    email,
    services,
    message: 'User has created their password',
  })
}

// Force password reset - generate token and send reset email
inviteRouter.post('/force-reset/:username', requireRole('admin', 'password_manager'), protectPasswordOperation, async (req, res) => {
  const { username } = req.params
  try {
    const r = await forceReset({ username, createdBy: req.user?.username })
    if (!r.emailSent) {
      return res.status(502).json({
        success: false,
        locked: false,
        emailSent: false,
        error: r.error || 'Failed to send password reset email',
      })
    }

    let message = `Password reset email sent to ${r.email}`
    if (r.locked === true) {
      message += ' Account locked.'
    } else if (r.error) {
      message += ` Account not locked — ${r.error}`
    } else {
      message += ' Account not locked — no lock was applied.'
    }

    res.json({
      success: true,
      username,
      email: r.email,
      locked: !!r.locked,
      sessionsRevoked: r.sessionsRevoked || 0,
      message,
    })
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.status).json({ error: error.message, code: error.code, status: error.status })
    }
    logger.error('Error force password reset:', error)
    res.status(500).json({ error: 'Failed to force password reset', code: 'INTERNAL_ERROR', status: 500 })
  }
})
