import { ActionIcon, type ActionIconProps, type DropdownItem, DropdownMenu } from '@lobehub/ui';

const MenuButton = ({
  items,
  ...props
}: Pick<ActionIconProps, 'active' | 'disabled' | 'icon' | 'title'> & { items: DropdownItem[] }) => (
  <DropdownMenu items={items}>
    <ActionIcon size={'small'} {...props} />
  </DropdownMenu>
);

export default MenuButton;
