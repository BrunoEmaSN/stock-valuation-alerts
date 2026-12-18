export interface InlineButton {
  text: string;
  /** callback_data de Telegram: máximo 64 bytes */
  data: string;
}

export interface SendOptions {
  /** filas de botones debajo del mensaje */
  buttons?: readonly (readonly InlineButton[])[];
  /** sin sonido ni vibración (Telegram `disable_notification`) */
  silent?: boolean;
}

export interface NotifierPort {
  /** Devuelve el id del mensaje enviado (para quitarle los botones después). */
  send(text: string, opts?: SendOptions): Promise<{ messageId: number }>;
  /** Responde al toque de un botón (quita el "cargando" del cliente) con un aviso corto opcional. */
  answerCallback(callbackId: string, text?: string): Promise<void>;
  /** Saca los botones de un mensaje ya enviado (para que no se registre dos veces la misma decisión). */
  clearButtons(chatId: number, messageId: number): Promise<void>;
}
