export class TelegramError extends Error {
  constructor(code, description, retryAfter, migrateTo) {
    super(description);
    this.name = 'TelegramError';
    this.code = code;
    this.retryAfter = retryAfter;
    /** The new id, when a group was turned into a supergroup. */
    this.migrateTo = migrateTo;
  }
}

/** Whether the bot can no longer work in the group, as opposed to one message being refused. */
export const isAccessLost = (error) => error instanceof TelegramError
  && (error.code === 403 || /chat not found|not enough rights|CHAT_ADMIN_REQUIRED|not a forum|upgraded to a supergroup/i.test(error.message));

/** Gmail answered with an error, so the request was certainly not carried out. */
export class GmailError extends Error {
  constructor(status, message) {
    super(`Gmail ${status}: ${message}`);
    this.name = 'GmailError';
    this.status = status;
  }
}

/** Google no longer accepts the saved login. */
export class LoginEndedError extends Error {
  constructor() {
    super('The Google login has ended');
    this.name = 'LoginEndedError';
  }
}
