export class ConversationError extends Error {
  constructor(readonly status: 401 | 404 | 409 | 503, message: string) {
    super(message);
  }
}
