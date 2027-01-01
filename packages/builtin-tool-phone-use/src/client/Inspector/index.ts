import { PhoneUseApiName } from '../../types';
import { PhoneUseActionInspector } from './PhoneUseInspector';

export const PhoneUseInspectors = {
  [PhoneUseApiName.connect]: PhoneUseActionInspector,
  [PhoneUseApiName.getStatus]: PhoneUseActionInspector,
  [PhoneUseApiName.observe]: PhoneUseActionInspector,
  [PhoneUseApiName.openApp]: PhoneUseActionInspector,
  [PhoneUseApiName.pressShortcut]: PhoneUseActionInspector,
  [PhoneUseApiName.requestUserTakeover]: PhoneUseActionInspector,
  [PhoneUseApiName.swipe]: PhoneUseActionInspector,
  [PhoneUseApiName.tap]: PhoneUseActionInspector,
  [PhoneUseApiName.typeText]: PhoneUseActionInspector,
};
