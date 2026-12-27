import { getDefaultModelProviderList } from 'model-bank/modelProviders';

import CustomProviderDetail from './CustomProviderDetail';
import ProviderDetail from './index';

const ProviderDetialPage = (props: { id?: string | null }) => {
  const { id } = props;

  const builtinProviderCard = getDefaultModelProviderList().find((v) => v.id === id);
  // if builtin provider
  if (!!builtinProviderCard) return <ProviderDetail source={'builtin'} {...builtinProviderCard} />;

  if (id) {
    return <CustomProviderDetail id={id} />;
  }
  return null;
};

export default ProviderDetialPage;
