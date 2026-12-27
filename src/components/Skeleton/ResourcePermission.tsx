'use client';

import { Flexbox } from '@lobehub/ui';
import { Form, type FormGroupItem, useForm } from '@lobehub/ui/form';
import type { ComponentType } from 'react';

import { FORM_STYLE } from '@/const/layoutTokens';
import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import type { RouteSkeletonProps } from '@/spa/router/routeMeta';
import { useDensityTokens } from '@/styles/density';

import SkeletonBar from './Bar';

interface ResourcePermissionSkeletonProps {
  /** The library screen adds a collaborators group under the access level. */
  collaborators?: boolean;
}

/**
 * The permission form while the record loads, drawn by the same `Form` the
 * loaded page uses so its groups keep their size and position.
 */
export const ResourcePermissionBodySkeleton = ({
  collaborators,
}: ResourcePermissionSkeletonProps) => {
  const { controlHeight } = useDensityTokens();
  const form = useForm();

  const groups: FormGroupItem[] = [
    {
      children: [
        {
          avatar: <SkeletonBar height={20} radius={'50%'} width={20} />,
          children: <SkeletonBar height={controlHeight} width={180} />,
          desc: <SkeletonBar height={12} width={260} />,
          label: <SkeletonBar height={16} width={120} />,
        },
      ],
      title: <SkeletonBar height={18} width={112} />,
    },
  ];
  if (collaborators)
    groups.push({
      children: (
        <Flexbox gap={12}>
          {Array.from({ length: 2 }).map((_, index) => (
            <Flexbox horizontal align={'center'} gap={12} key={index}>
              <SkeletonBar height={32} radius={'50%'} width={32} />
              <SkeletonBar height={14} width={140 + index * 32} />
            </Flexbox>
          ))}
        </Flexbox>
      ),
      desc: <SkeletonBar height={12} width={240} />,
      extra: <SkeletonBar height={controlHeight} width={96} />,
      title: <SkeletonBar height={18} width={96} />,
    });

  return (
    <Flexbox aria-busy>
      <Form form={form} items={groups} itemsType={'group'} {...FORM_STYLE} />
    </Flexbox>
  );
};

/** Page / library → permission: breadcrumb header and the form in its container. */
const ResourcePermissionSkeleton = ({
  chrome = 'page',
  collaborators,
}: RouteSkeletonProps & ResourcePermissionSkeletonProps) => (
  <Flexbox aria-busy height={'100%'} width={'100%'}>
    {chrome !== 'body' && (
      <NavHeader
        left={<SkeletonBar height={16} width={180} />}
        styles={{ left: { paddingInlineStart: 24 } }}
      />
    )}
    <Flexbox flex={1} style={{ overflow: 'hidden' }} width={'100%'}>
      <WideScreenContainer>
        <Flexbox gap={16} paddingBlock={16}>
          <ResourcePermissionBodySkeleton collaborators={collaborators} />
        </Flexbox>
      </WideScreenContainer>
    </Flexbox>
  </Flexbox>
);

/** The route skeleton for one permission screen. */
export const createResourcePermissionSkeleton = (
  collaborators = false,
): ComponentType<RouteSkeletonProps> => {
  const Skeleton = (props: RouteSkeletonProps) => (
    <ResourcePermissionSkeleton {...props} collaborators={collaborators} />
  );
  Skeleton.displayName = collaborators ? 'LibraryPermissionSkeleton' : 'PagePermissionSkeleton';
  return Skeleton;
};
