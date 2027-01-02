import type {
  UserMemoryEdgeRelation,
  UserMemoryEntityNameKind,
  UserMemoryEntityType,
  UserMemoryOperationType,
} from '@lobechat/types';

export const GLOSSARY_ENTITY_TYPES: UserMemoryEntityType[] = [
  'product',
  'concept',
  'term',
  'project',
  'repo',
  'org',
  'person',
  'place',
  'other',
];

export const ENTITY_NAME_KINDS: UserMemoryEntityNameKind[] = ['alias', 'former', 'wrong'];

export const ENTITY_TYPE_LABEL_KEYS: Record<UserMemoryEntityType, string> = {
  concept: 'glossary.type.concept',
  customer: 'glossary.type.org',
  investor: 'glossary.type.org',
  org: 'glossary.type.org',
  other: 'glossary.type.other',
  person: 'glossary.type.person',
  place: 'glossary.type.place',
  product: 'glossary.type.product',
  project: 'glossary.type.project',
  repo: 'glossary.type.repo',
  self: 'glossary.type.person',
  term: 'glossary.type.term',
};

export const NAME_KIND_LABEL_KEYS: Record<UserMemoryEntityNameKind, string> = {
  alias: 'glossary.nameKind.alias',
  former: 'glossary.nameKind.former',
  wrong: 'glossary.nameKind.wrong',
};

export const RELATION_LABEL_KEYS: Record<UserMemoryEdgeRelation, string> = {
  contradicts: 'glossary.relation.contradicts',
  distinct_from: 'glossary.relation.distinctFrom',
  mentions: 'glossary.relation.mentions',
  related_to: 'glossary.relation.relatedTo',
  supersedes: 'glossary.relation.supersedes',
};

export const OPERATION_LABEL_KEYS: Record<UserMemoryOperationType, string> = {
  alias: 'glossary.op.alias',
  attach: 'glossary.op.attach',
  create: 'glossary.op.create',
  drop: 'glossary.op.drop',
  merge: 'glossary.op.merge',
  route: 'glossary.op.attach',
  split: 'glossary.op.attach',
  status: 'glossary.op.status',
  supersede: 'glossary.op.merge',
};
