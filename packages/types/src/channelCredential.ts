/**
 * A saved credential the sender attached to a message, by reference: the message never holds its
 * value. The text names it as inline code. Text alone grants nothing, since anyone can type or paste
 * it; only this reference lets the Agents answering that message use the credential.
 */
export interface ChannelMessageCredential {
  key: string;
  name: string;
}
