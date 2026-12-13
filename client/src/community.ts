import { env, ExtensionContext, QuickPickItem, Uri, window, workspace } from 'vscode';
import {
  applyAnswer, INITIAL_RATING_PROMPT_STATE, RatingPromptAnswer, RatingPromptState, recordUse, REPOSITORY_URL, reviewUrl, shouldPrompt,
} from './ratingPrompt';

export const COMMUNITY_COMMAND = 'traefik.starOnGitHub';

const STATE_KEY = 'traefik.ratingPrompt';
const RATE_ACTION = 'Rate';
const STAR_ACTION = 'Star on GitHub';
const LATER_ACTION = 'Later';
const NEVER_ACTION = "Don't ask again";

const ANSWERS: Readonly<Record<string, RatingPromptAnswer>> = {
  [RATE_ACTION]: 'rate', [STAR_ACTION]: 'star', [LATER_ACTION]: 'later', [NEVER_ACTION]: 'never',
};

const COMMUNITY_LINKS: readonly (QuickPickItem & { url: string })[] = [
  { label: '$(star) Star on GitHub', detail: 'A star helps other Traefik users find the extension.', url: REPOSITORY_URL },
  { label: '$(bug) Report an issue', detail: 'Bug reports and feature requests.', url: `${REPOSITORY_URL}/issues/new/choose` },
  { label: '$(comment-discussion) Ask in Discussions', detail: 'Questions and ideas.', url: `${REPOSITORY_URL}/discussions` },
];

/**
 * Returns a callback for each Traefik file the language server validated. After
 * enough days of use (never in the first session) it occasionally offers rating
 * and starring links. Nothing is sent anywhere; links open only on click.
 */
export function createRatingPrompt(context: ExtensionContext): () => void {
  const isFirstSession = readState(context).firstUseAt === undefined;
  let promptedThisSession = false;

  const onValidatedFile = async (): Promise<void> => {
    const now = new Date();
    const current = readState(context);
    const state = recordUse(current, now);
    if (state !== current) await context.globalState.update(STATE_KEY, state);
    if (!isEnabled() || !shouldPrompt(state, { isFirstSession, promptedThisSession }, now)) return;
    promptedThisSession = true;
    await showPrompt(context);
  };

  return () => { onValidatedFile().catch(() => undefined); };
}

export async function showCommunityLinks(): Promise<void> {
  const picked = await window.showQuickPick(COMMUNITY_LINKS, { placeHolder: 'Traefik Config (GMM) is open source on GitHub' });
  if (picked) await env.openExternal(Uri.parse(picked.url));
}

async function showPrompt(context: ExtensionContext): Promise<void> {
  const selected = await window.showInformationMessage(
    'Is Traefik Config (GMM) useful to you? A rating or a GitHub star helps other developers find it.',
    RATE_ACTION, STAR_ACTION, LATER_ACTION, NEVER_ACTION,
  );
  const answer = selected === undefined ? undefined : ANSWERS[selected];
  await context.globalState.update(STATE_KEY, applyAnswer(readState(context), answer, new Date()));

  if (answer === 'rate') {
    const { publisher, name } = context.extension.packageJSON as { publisher: string; name: string };
    await env.openExternal(Uri.parse(reviewUrl(env.appName, publisher, name)));
  } else if (answer === 'star') {
    await env.openExternal(Uri.parse(REPOSITORY_URL));
  }
}

function readState(context: ExtensionContext): RatingPromptState {
  return context.globalState.get<RatingPromptState>(STATE_KEY, INITIAL_RATING_PROMPT_STATE);
}

function isEnabled(): boolean {
  return workspace.getConfiguration('traefik').get<boolean>('ratingPrompt.enabled', true);
}
