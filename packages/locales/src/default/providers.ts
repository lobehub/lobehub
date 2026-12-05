import { getDefaultModelProviderList } from 'model-bank/modelProviders';
import LobeHubProvider from 'model-bank/modelProviders/lobehub';

const locales: Record<`${string}.description`, string> = {};

const providers = [LobeHubProvider, ...getDefaultModelProviderList()];

providers.forEach((provider) => {
  if (!provider.description) return;
  locales[`${provider.id}.description`] = provider.description;
});

export default locales;
