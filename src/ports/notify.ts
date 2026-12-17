export interface NotifierPort {
  send(text: string): Promise<void>;
}
