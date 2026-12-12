// Deep import: the fallback composer paints before the editor chunk loads, so it
// must not pull in the Skeleton barrel or the device switcher behind it.
import SkeletonBar from '@/components/Skeleton/Bar';

/** Holds the device chip's place while the composer or the agent is still loading. */
const DeviceSelectSkeleton = () => <SkeletonBar height={16} radius={4} width={72} />;

export default DeviceSelectSkeleton;
