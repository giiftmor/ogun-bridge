import express from 'express'
import { authentikClient } from '../services/authentikClient.js'
import { ldapClient } from '../services/ldapClient.js'
import { logger } from '../utils/logger.js'
import { authenticate } from '../middleware/auth.js'
import { createAuditLog } from '../services/auditService.js'
import { AppError } from '../utils/AppError.js'
import { invite } from '../services/passwordFlows.js'

export const onboardingRouter = express.Router()

onboardingRouter.use(authenticate)

onboardingRouter.post('/', async (req, res) => {
  try {
    const { username, name, email, groupPks, sendInvite } = req.body

    if (!username) throw new AppError('VALIDATION_ERROR', 'Username is required')

    // Step 1: Create user in Authentik
    const authentikUser = await authentikClient.createUser({
      username,
      name: name || username,
      email: email || `${username}@spectres.co.za`,
    })

    let ldapCreated = false
    try {
      await ldapClient.createUser(username, {
        name: name || username,
        cn: name || username,
        sn: name || username,
        mail: email || `${username}@spectres.co.za`,
      })
      ldapCreated = true
    } catch (ldapErr) {
      logger.warn('LDAP user creation failed:', ldapErr.message)
    }

    // Step 2: Add user to selected groups
    const addedGroups = []
    if (groupPks && Array.isArray(groupPks)) {
      for (const groupPk of groupPks) {
        try {
          await authentikClient.addUserToGroup(groupPk, username)
          addedGroups.push(groupPk)
        } catch (groupErr) {
          logger.warn(`Failed to add user to group ${groupPk}:`, groupErr.message)
        }
      }
    }

    // Step 3: Send invite if requested
    let inviteResult = null
    if (sendInvite) {
      try {
        inviteResult = await invite({ username, createdBy: req.user?.username })
      } catch (inviteErr) {
        logger.error('Invite failed during onboarding:', inviteErr.message)
        inviteResult = { success: false, error: inviteErr.message }
      }
    }

    await createAuditLog({
      action: 'user_onboarded',
      actor: req.user?.username || 'api',
      entity_type: 'user',
      entity_id: username,
      changes: { username, name, email, groups: addedGroups, sendInvite, inviteSent: inviteResult?.success },
      source: 'api',
    })

    res.json({
      success: true,
      message: `User '${username}' onboarded successfully`,
      user: authentikUser,
      ldapCreated,
      groupsAdded: addedGroups.length,
      inviteSent: inviteResult?.success || false,
      inviteError: inviteResult?.error || null,
    })
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.status).json({ error: error.message, code: error.code, status: error.status })
    }
    logger.error('Onboarding error:', error)
    res.status(500).json({ error: 'Failed to onboard user', code: 'INTERNAL_ERROR', status: 500 })
  }
})

