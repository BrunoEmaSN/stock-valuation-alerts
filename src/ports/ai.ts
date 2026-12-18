import type { LeadershipProfile } from '../core/insiders';

/**
 * Trayectoria del equipo directivo escrita por una IA con búsqueda web (spec §6.7.3). Solo texto con fuentes; nunca
 * cifras. Error clasificado (`ProviderError`) si falla.
 */
export interface ProfilePort {
  readonly name: string;
  leadership(company: { ticker: string; name: string }, today: string): Promise<LeadershipProfile>;
}
