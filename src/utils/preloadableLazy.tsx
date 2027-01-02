import type { ComponentType } from 'react';
import { lazy } from 'react';

export type LazyModule<P> = { default: ComponentType<P> } | ComponentType<P>;

function resolveLazyModule<P>(module: LazyModule<P>): { default: ComponentType<P> } {
  if (module == null) {
    throw new Error(
      'Dynamic import resolved to undefined. This usually means a chunk failed to load.',
    );
  }
  if (typeof module === 'function') {
    return { default: module };
  }
  if ('default' in module) {
    return module as { default: ComponentType<P> };
  }
  return { default: module as unknown as ComponentType<P> };
}

/**
 * React-only preloadable lazy wrapper shared by the main app router and the
 * auth SPA router (kept free of store/provider imports so `dist/auth` stays lean).
 */
export const createPreloadableComponent = <P = NonNullable<unknown>,>(
  importFn: () => Promise<LazyModule<P>>,
) => {
  let loadPromise: Promise<{ default: ComponentType<P> }> | undefined;
  let ResolvedComponent: ComponentType<P> | undefined;

  const load = () => {
    if (!loadPromise) {
      loadPromise = importFn()
        .then(resolveLazyModule<P>)
        .then((module) => {
          ResolvedComponent = module.default;
          return module;
        })
        .catch((error) => {
          loadPromise = undefined;
          throw error;
        });
    }

    return loadPromise;
  };

  const LazyComponent = lazy(load);
  const PreloadableComponent = (props: P) => {
    const Component = ResolvedComponent;

    if (Component) {
      // @ts-ignore generic route props are resolved by the imported component
      return <Component {...props} />;
    }

    // @ts-ignore generic route props are resolved by the imported component
    return <LazyComponent {...props} />;
  };

  return {
    Component: PreloadableComponent,
    preload: async () => {
      await load();
    },
  };
};
