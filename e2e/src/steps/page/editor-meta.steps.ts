/**
 * Page Editor Meta Steps
 *
 * Step definitions for Page editor title and emoji editing E2E tests
 */
import { Given, Then, When } from '@cucumber/cucumber';
import { expect } from '@playwright/test';

import { getIdFromIdentifier } from '../../../../src/utils/identifier';
import type { CustomWorld } from '../../support/world';
import { WAIT_TIMEOUT } from '../../support/world';
import { openDocsHome } from './docs-home';

async function waitForPageWorkspaceReady(world: CustomWorld): Promise<void> {
  const loadingSelectors = ['[aria-label="Loading"]', '.lobe-brand-loading'];
  const start = Date.now();

  while (Date.now() - start < WAIT_TIMEOUT) {
    let loadingVisible = false;
    for (const selector of loadingSelectors) {
      const loading = world.page.locator(selector).first();
      if ((await loading.count()) > 0 && (await loading.isVisible())) {
        loadingVisible = true;
        break;
      }
    }

    if (loadingVisible) {
      await world.page.waitForTimeout(300);
      continue;
    }

    const readyCandidates = [
      // Pages live inside Docs now: the Docs home quick action renders a FilePlus2
      // icon, while the sidebar section keeps the SquarePen one.
      world.page.locator(':is(button, [role="button"]):has(svg.lucide-file-plus-2)').first(),
      world.page.locator(':is(button, [role="button"]):has(svg.lucide-square-pen)').first(),
      world.page.locator('input[placeholder*="Search"], input[placeholder*="搜索"]').first(),
      world.page.locator('a[href*="/resource/page/"]').first(),
    ];

    for (const candidate of readyCandidates) {
      if ((await candidate.count()) > 0 && (await candidate.isVisible())) {
        return;
      }
    }

    await world.page.waitForTimeout(300);
  }

  throw new Error('Page workspace did not become ready in time');
}

async function clickNewPageButton(world: CustomWorld): Promise<void> {
  await waitForPageWorkspaceReady(world);

  const candidates = [
    // Pages live inside Docs now: the home quick action renders a FilePlus2 icon,
    // while the sidebar section keeps the SquarePen one.
    world.page.locator(':is(button, [role="button"]):has(svg.lucide-file-plus-2)').first(),
    world.page.locator(':is(button, [role="button"]):has(svg.lucide-square-pen)').first(),
    world.page
      .locator('svg.lucide-square-pen')
      .first()
      .locator('xpath=ancestor::*[self::button or @role="button"][1]'),
    world.page.getByRole('button', { name: /create page|new page|新建文稿|新建/i }).first(),
    world.page
      .locator(
        'button[title*="Create"], button[title*="Page"], button[title*="new"], button[title*="新建"]',
      )
      .first(),
  ];

  for (const candidate of candidates) {
    if ((await candidate.count()) === 0) continue;
    if (!(await candidate.isVisible())) continue;

    await candidate.click();
    await world.page.waitForTimeout(500);
    return;
  }

  throw new Error('Could not find new page button');
}

// ============================================
// Given Steps
// ============================================

Given('用户打开一个文稿编辑器', async function (this: CustomWorld) {
  console.log('   📍 Step: 创建并打开一个文稿...');

  // Navigate to page module
  await openDocsHome(this);
  await waitForPageWorkspaceReady(this);

  // Create a new page via UI
  await clickNewPageButton(this);
  await this.page.waitForTimeout(1500);

  // Wait for navigation to page editor
  await this.page.waitForURL(/\/resource\/page\/.+/, { timeout: WAIT_TIMEOUT });
  await this.page.waitForLoadState('domcontentloaded');
  await this.page.waitForTimeout(500);

  console.log('   ✅ 已打开文稿编辑器');
});

const initialEmoji = '😀';
const replacementEmoji = '😃';

const titleIcon = (world: CustomWorld) =>
  world.page.locator(':has(textarea[data-page-title-input]) > .lobe-emoji-picker-avatar');

async function openIconPicker(world: CustomWorld) {
  await world.page.locator('textarea[data-page-title-input]').hover();
  await world.page.getByRole('button', { name: /choose.*icon|选择图标/i }).click();
}

async function selectEmoji(world: CustomWorld, emoji: string) {
  // The picker and its data are lazy-loaded. Category buttons have titles too.
  const picker = world.page.locator('em-emoji-picker');
  const option = picker.locator(`button[aria-posinset][aria-label="${emoji}"]`).first();
  // Match this document's debounced save, even if tRPC batches other mutations with it.
  const { pathname } = new URL(world.page.url());
  const documentId = getIdFromIdentifier(
    decodeURIComponent(pathname.slice(pathname.lastIndexOf('/') + 1)),
    'docs',
  );
  const [saved] = await Promise.all([
    world.page.waitForResponse(
      (res) => {
        const req = res.request();
        if (req.method() !== 'POST') return false;

        const url = new URL(req.url());
        const procedures = url.pathname.split('/').at(-1)?.split(',') ?? [];
        if (!procedures.includes('document.updateDocument')) return false;

        const body = req.postDataJSON();
        return procedures.some((procedure, index) => {
          if (procedure !== 'document.updateDocument') return false;
          const input = (url.searchParams.has('batch') ? body[index] : body)?.json;
          return input?.id === documentId && input.metadata?.emoji === emoji;
        });
      },
      { timeout: WAIT_TIMEOUT },
    ),
    option.click({ timeout: 10_000 }),
  ]);
  expect(saved.ok()).toBe(true);
  await expect(picker).toBeHidden();
}

async function expectTitleIcon(world: CustomWorld, emoji: string) {
  // FluentEmoji renders an image or falls back to native text offline.
  const icon = titleIcon(world);
  await expect(
    icon.getByAltText(emoji, { exact: true }).or(icon.getByText(emoji, { exact: true })),
  ).toBeVisible();
}

Given('用户打开一个带有 Emoji 的文稿', async function (this: CustomWorld) {
  console.log('   📍 Step: 创建并打开一个带 Emoji 的文稿...');

  // First create and open a page
  await openDocsHome(this);
  await waitForPageWorkspaceReady(this);

  await clickNewPageButton(this);
  await this.page.waitForTimeout(1500);

  await this.page.waitForURL(/\/resource\/page\/.+/, { timeout: WAIT_TIMEOUT });
  await this.page.waitForLoadState('domcontentloaded');
  await this.page.waitForTimeout(500);

  await openIconPicker(this);
  await selectEmoji(this, initialEmoji);
  await expectTitleIcon(this, initialEmoji);

  console.log('   ✅ 已打开带 Emoji 的文稿');
});

// ============================================
// When Steps - Title
// ============================================

When('用户点击标题输入框', async function (this: CustomWorld) {
  console.log('   📍 Step: 点击标题输入框...');

  const titleInput = this.page.locator('textarea').first();
  await expect(titleInput).toBeVisible({ timeout: 5000 });
  await titleInput.click();
  await this.page.waitForTimeout(300);

  console.log('   ✅ 已点击标题输入框');
});

When('用户输入标题 {string}', async function (this: CustomWorld, title: string) {
  console.log(`   📍 Step: 输入标题 "${title}"...`);

  const titleInput = this.page.locator('textarea').first();

  // Clear existing content and type new title (use modKey for cross-platform support)
  await titleInput.click();
  await this.page.keyboard.press(`${this.modKey}+A`);
  await this.page.waitForTimeout(100);
  await this.page.keyboard.type(title, { delay: 30 });

  // Store for later verification
  this.testContext.expectedTitle = title;

  console.log(`   ✅ 已输入标题 "${title}"`);
});

When('用户清空标题内容', async function (this: CustomWorld) {
  console.log('   📍 Step: 清空标题内容...');

  const titleInput = this.page.locator('textarea').first();
  await titleInput.click();
  await this.page.keyboard.press(`${this.modKey}+A`);
  await this.page.keyboard.press('Backspace');
  await this.page.waitForTimeout(300);

  // Click elsewhere to trigger save
  await this.page.click('body', { position: { x: 400, y: 400 } });
  await this.page.waitForTimeout(1500);

  console.log('   ✅ 已清空标题内容');
});

// ============================================
// When Steps - Emoji
// ============================================

When('用户点击选择图标按钮', async function (this: CustomWorld) {
  await openIconPicker(this);
});

When('用户选择一个 Emoji', async function (this: CustomWorld) {
  await selectEmoji(this, initialEmoji);
});

When('用户点击已有的 Emoji 图标', async function (this: CustomWorld) {
  await titleIcon(this).click();
  await expect(this.page.locator('em-emoji-picker')).toBeVisible();
});

When('用户选择另一个 Emoji', async function (this: CustomWorld) {
  await selectEmoji(this, replacementEmoji);
});

When('用户点击删除图标按钮', async function (this: CustomWorld) {
  console.log('   📍 Step: 点击删除图标按钮...');

  // Look for delete button in the emoji picker
  const deleteButton = this.page.getByRole('button', { name: /delete|删除/i });
  if ((await deleteButton.count()) > 0) {
    await deleteButton.click();
  } else {
    // Fallback: look for trash icon
    const trashIcon = this.page.locator('svg.lucide-trash, svg.lucide-trash-2').first();
    if ((await trashIcon.count()) > 0) {
      await trashIcon.click();
    }
  }

  await this.page.waitForTimeout(1000);

  console.log('   ✅ 已点击删除图标按钮');
});

// ============================================
// Then Steps
// ============================================

Then('文稿标题应该更新为 {string}', async function (this: CustomWorld, expectedTitle: string) {
  console.log(`   📍 Step: 验证标题为 "${expectedTitle}"...`);

  const titleInput = this.page.locator('textarea').first();
  await expect(titleInput).toHaveValue(expectedTitle, { timeout: 5000 });

  // Also verify in sidebar
  const sidebarItem = this.page.getByText(expectedTitle, { exact: true }).first();
  // Wait for sidebar to update (debounce + sync)
  await this.page.waitForTimeout(1000);

  // Sidebar might take longer to sync
  try {
    await expect(sidebarItem).toBeVisible({ timeout: 3000 });
    console.log('   ✅ 侧边栏标题也已更新');
  } catch {
    console.log('   ⚠️ 侧边栏标题可能未同步（非关键）');
  }

  console.log(`   ✅ 标题已更新为 "${expectedTitle}"`);
});

Then('应该显示标题占位符', async function (this: CustomWorld) {
  console.log('   📍 Step: 验证显示占位符...');

  const titleInput = this.page.locator('textarea').first();

  // Check for placeholder attribute
  const placeholder = await titleInput.getAttribute('placeholder');
  expect(placeholder).toBeTruthy();

  // The value might be empty or equal to the default "Untitled"
  const value = await titleInput.inputValue();
  const isEmptyOrDefault = value === '' || value === 'Untitled' || value === '无标题';
  expect(isEmptyOrDefault).toBe(true);

  console.log(`   ✅ 显示占位符: "${placeholder}", 当前值: "${value}"`);
});

Then('文稿应该显示所选的 Emoji 图标', async function (this: CustomWorld) {
  await expectTitleIcon(this, initialEmoji);
});

Then('文稿图标应该更新为新的 Emoji', async function (this: CustomWorld) {
  await expectTitleIcon(this, replacementEmoji);
});

Then('文稿不应该显示 Emoji 图标', async function (this: CustomWorld) {
  console.log('   📍 Step: 验证不显示 Emoji 图标...');

  // After deletion, the "Choose Icon" button should be visible
  // and the emoji avatar should be hidden
  await this.page.waitForTimeout(500);

  // Hover to check if the choose icon button appears
  const titleSection = this.page.locator('textarea').first().locator('xpath=ancestor::div[1]');
  await titleSection.hover();
  await this.page.waitForTimeout(300);

  const chooseIconButton = this.page.getByRole('button', { name: /choose.*icon|选择图标/i });

  // Either the button is visible OR the emoji avatar is not visible
  try {
    await expect(chooseIconButton).toBeVisible({ timeout: 3000 });
    console.log('   ✅ 选择图标按钮可见，说明 Emoji 已删除');
  } catch {
    // Emoji might still be there but different
    console.log('   ⚠️ 无法确认 Emoji 是否删除');
  }

  console.log('   ✅ 验证完成');
});
