import { describe, expect, it } from 'vitest';

import { ModelProvider } from '../const/modelProvider';
import {
  DEFAULT_MODEL_PROVIDER_LIST,
  getProviderDisplayName,
  isProviderDisableBrowserRequest,
  TellhowProviderCard as ExportedCard,
} from './index';
import TellhowProviderCard from './tellhow';

describe('Tellhow provider', () => {
  it('is registered as a built-in provider under the tellhow id', () => {
    expect(ModelProvider.Tellhow).toBe('tellhow');
    expect(ExportedCard).toBe(TellhowProviderCard);
    expect(DEFAULT_MODEL_PROVIDER_LIST.filter((card) => card.id === 'tellhow')).toEqual([
      TellhowProviderCard,
    ]);
    expect(getProviderDisplayName('tellhow')).toBe('Tellhow AI');
  });

  it('names itself with plain brand copy, like the other built-in cards', () => {
    expect(TellhowProviderCard.name).toBe('Tellhow AI');
    expect(TellhowProviderCard.description).toBe('Enterprise built-in model service');
  });

  // `@lobehub/icons` has no `tellhow` mark, so the card must ship its own logo;
  // without it every ProviderCombine surface drops the name and shows a grey
  // fallback glyph. The asset itself lives in the app's `public/`, so the
  // settings-card test asserts it resolves — this one pins the field.
  it('ships its own logo because @lobehub/icons has no tellhow mark', () => {
    expect(TellhowProviderCard.logo).toBe('/avatars/tellhow-ai.png');
  });

  it('hides credentials, endpoint and client-side relay from end users', () => {
    expect(TellhowProviderCard).toMatchObject({
      chatModels: [],
      disableBrowserRequest: true,
      enabled: true,
      id: 'tellhow',
      name: 'Tellhow AI',
      proxyUrl: false,
      showApiKey: false,
      showChecker: false,
      showConfig: false,
      url: '',
    });
    expect(TellhowProviderCard.description).toBeTruthy();
    expect(TellhowProviderCard.settings).toMatchObject({
      disableBrowserRequest: true,
      modelEditable: false,
      proxyUrl: false,
      sdkType: 'openai',
      showAddNewModel: false,
      showApiKey: false,
      showChecker: false,
      showModelFetcher: false,
    });
    // Company credentials never leave the server.
    expect(isProviderDisableBrowserRequest('tellhow')).toBe(true);
  });
});
