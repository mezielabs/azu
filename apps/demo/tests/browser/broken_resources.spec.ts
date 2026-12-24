import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { defineScreen, filter, metric } from '@mezielabs/azu'
import { accessAdmin } from '#abilities/main'
import categoryResource from '#admin/resources/category_resource'
import orderResource from '#admin/resources/order_resource'
import productResource from '#admin/resources/product_resource'
import tagResource from '#admin/resources/tag_resource'
import Category from '#models/category'
import Product from '#models/product'
import Tag from '#models/tag'
import { copyResource, createUser, withResources, withScreen } from '../functional/admin/helpers.ts'
import { axeViolations } from './axe.ts'

/** AZU_SHOTS=<folder> keeps a screenshot of each state, to look at */
async function shot(page: any, name: string) {
  const folder = process.env.AZU_SHOTS
  if (folder) await page.screenshot({ path: `${folder}/${name}.png`, fullPage: true })
}

const twice = (name: string) => ({ filters: [filter.boolean(name), filter.boolean(name)] })

async function catalog() {
  const category = await Category.create({ name: 'Kitchen', slug: 'kitchen-broken' })
  const tag = await Tag.create({ name: 'Handmade', slug: 'handmade-broken' })
  const product = await Product.create({
    categoryId: category.id,
    name: 'Clay pot',
    sku: 'BROKEN-1',
    price: '1500.00',
    stock: 3,
    status: 'published',
    isFeatured: false,
  })
  await product.related('tags').attach([tag.id])
  return { category, tag, product }
}

/** A resource that can't open, in the browser (#128) */
test.group('A broken resource', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('its page says what to fix, and the panel around it works', async ({
    visit,
    browserContext,
    assert,
    cleanup,
  }) => {
    await withResources({ products: [copyResource(productResource, twice('stock'))] }, cleanup)
    await browserContext.loginAs(await createUser('admin'))
    const page = await visit('/admin/resources/products')
    await page.getByRole('heading', { name: 'Products', level: 1 }).waitFor()
    const alert = page.getByRole('alert')
    assert.include(await alert.innerText(), 'has two filters named "stock"')
    assert.deepEqual(await axeViolations(page), [])
    await shot(page, 'page')

    const navigation = page.getByRole('navigation').first()
    assert.equal(await navigation.getByRole('link', { name: 'Products' }).count(), 0)
    await navigation.getByRole('link', { name: 'Tags' }).click()
    await page.getByRole('heading', { name: 'Tags', level: 1 }).waitFor()
  })

  test('a form with relations to one says so, and saving keeps their values', async ({
    visit,
    browserContext,
    assert,
    cleanup,
  }) => {
    const { product, category, tag } = await catalog()
    await withResources(
      {
        categories: [copyResource(categoryResource, twice('slug'))],
        tags: [copyResource(tagResource, twice('slug'))],
      },
      cleanup
    )
    await browserContext.loginAs(await createUser('admin'))
    const page = await visit(`/admin/resources/products/${product.id}/edit`)
    const categories = "The Categories resource can't open until its configuration is fixed"
    const tagged = "The Tags resource can't open until its configuration is fixed"
    await page.getByText(`${categories}, so this is read-only.`).waitFor()
    // The tags control loads on demand
    await page.getByText(`${tagged}, so this can't be shown.`).waitFor()
    const tags = page.locator('[data-azu-field="tags"]')
    assert.notInclude(await tags.innerText(), 'None', 'it has tags; they only can’t be shown')
    assert.deepEqual(await axeViolations(page), [])
    await shot(page, 'form')

    await page.getByRole('textbox', { name: 'Name' }).fill('Clay jug')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await page.getByRole('heading', { name: 'Clay jug', level: 1 }).waitFor()
    await product.refresh()
    assert.equal(product.name, 'Clay jug')
    assert.equal(product.categoryId, category.id)
    const attached = await product.related('tags').query()
    assert.deepEqual(
      attached.map((item) => item.id),
      [tag.id]
    )

    // The detail page it lands on
    assert.isTrue(await page.getByText(categories).isVisible())
    assert.isTrue(await page.getByText(tagged).isVisible())
    assert.isTrue(await page.getByText('Kitchen').first().isVisible())
    assert.deepEqual(await axeViolations(page), [])
    await shot(page, 'detail')
  })

  test('a hasMany table and a widget say so in place of their data', async ({
    visit,
    browserContext,
    assert,
    cleanup,
  }) => {
    const { category } = await catalog()
    const broken = copyResource(productResource, twice('stock'))
    await withResources({ products: [broken] }, cleanup)
    await withScreen(
      'stock',
      defineScreen({
        label: 'Stock',
        ability: accessAdmin,
        widgets: [
          metric.value('Products').count(broken as unknown as typeof productResource),
          metric.value('Orders').count(orderResource),
        ],
      }),
      cleanup
    )
    await browserContext.loginAs(await createUser('admin'))
    const page = await visit(`/admin/resources/categories/${category.id}`)
    const table = page.locator('[data-azu-relation="products"]')
    await table.waitFor()
    assert.include(await table.innerText(), "The Products resource can't open")
    assert.equal(await table.locator('table').count(), 0)
    assert.deepEqual(await axeViolations(page), [])
    await shot(page, 'relation')

    await page.goto('/admin/screens/stock')
    await page.getByText("The Products resource's configuration needs fixing").waitFor()
    assert.equal(await page.locator('.azu-widget-error').count(), 1)
    assert.deepEqual(await axeViolations(page), [])
    await shot(page, 'widget')
  })
})
