/**
 * The notification senders Flytower knows, by channel kind. The built-in ones register here;
 * the notifier and the channel checks look a sender up instead of naming one.
 */
import { Registry } from '../registry'
import { discordSender } from './discord'
import { ntfySender } from './ntfy'
import type { NotifySender } from './types'
import { webhookSender } from './webhook'

export const notifySenders = new Registry<NotifySender>('notification sender')

for (const sender of [discordSender, ntfySender, webhookSender]) notifySenders.register(sender)
