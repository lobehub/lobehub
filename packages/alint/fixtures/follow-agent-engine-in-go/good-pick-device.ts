// @ts-nocheck — alint calibration fixture, not production code.
import debug from 'debug';

const log = debug('lobe-server:agent-run');

/** The device of a run that has not started yet: the topic's own, else the agent's default. */
export const pickDevice = async ({ agentConfig, devices, topic }) => {
  const wanted = topic?.metadata?.boundDeviceId ?? agentConfig.defaultDeviceId;
  const device = devices.find(({ deviceId }) => deviceId === wanted);
  if (!device) log('no device for topic %s', topic?.id);
  if (device && !device.canRun) throw new Error('This device does not take runs');

  return device?.online ? device : undefined;
};
