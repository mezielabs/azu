import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import ace from '@adonisjs/core/services/ace'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import type { ApiClient } from '@japa/api-client'
import { action, defineScreen, filter, metric } from '@mezielabs/azu'
import { accessAdmin } from '#abilities/main'
import categoryResource from '#admin/resources/category_resource'
import orderResource from '#admin/resources/order_resource'
import productResource from '#admin/resources/product_resource'
import tagResource from '#admin/resources/tag_resource'
import Category from '#models/category'
import Product from '#models/product'
import Tag from '#models/tag'
import type User from '#models/user'
import CategoryPolicy from '#policies/category_policy'
import ProductPolicy from '#policies/product_policy'
import TagPolicy from '#policies/tag_policy'
import { copyResource, createUser, withHome, withResources, withScreen } from './helpers.ts'

const PRODUCTS = '/admin/resources/products'
const unique = () => randomUUID().slice(0, 8).toUpperCase()

/** Two filters of one name: the mistake most tests here break a resource with */
const twice = [filter.boolean('isFeatured'), filter.boolean('isFeatured')]
const TWICE = 'has two filters named "isFeatured"'

/** Only admins may list, so staff see nothing of what's wrong */
class AdminsListProducts extends ProductPolicy {
  viewList(user: User) {
    return user.role === 'admin'
  }
}

async function catalog() {
  const category = await Category.create({ name: 'Kitchen', slug: `k-${unique()}` })
  const tag = await Tag.create({ name: `Clay ${unique()}`, slug: `clay-${unique()}` })
  const product = await Product.create({
    categoryId: category.id,
    name: 'Clay pot',
    sku: `T-${unique()}`,
    price: '5.00',
    stock: 2,
    status: 'draft',
    isFeatured: false,
  })
  await product.related('tags').attach([tag.id])
  return { category, tag, product }
}

type Catalog = Awaited<ReturnType<typeof catalog>>

/** Everything a request to the products resource could change */
async function stored() {
  const tables = ['products', 'product_tag', 'categories', 'tags']
  return JSON.stringify(
    await Promise.all(tables.map((table) => db.from(table).orderBy('id', 'asc')))
  )
}

const values = ({ category, tag, product }: Catalog) => ({
  name: 'Renamed pot',
  sku: product.sku,
  price: '9.00',
  status: 'draft',
  categoryId: category.id,
  tagIds: [tag.id],
})

type Call = { method: 'get' | 'post' | 'put'; path: string; json?: object; writes?: boolean }

/** A request to every resource route, by its name in the router */
const ROUTES: Record<string, (data: Catalog) => Call[]> = {
  'index': () => [{ method: 'get', path: '' }],
  'create': () => [{ method: 'get', path: '/create' }],
  'store': (data) => [
    {
      method: 'post',
      path: '/create',
      json: { ...values(data), sku: `N-${unique()}` },
      writes: true,
    },
  ],
  'show': ({ product }) => [{ method: 'get', path: `/${product.id}` }],
  'edit': ({ product }) => [{ method: 'get', path: `/${product.id}/edit` }],
  'update': (data) => [
    { method: 'put', path: `/${data.product.id}/edit`, json: values(data), writes: true },
  ],
  'actions.run': ({ product }) => {
    const ids = [product.id]
    const matching = { search: product.sku, filters: {}, count: 1 }
    const run = (path: string, json: object): Call => ({
      method: 'post',
      path: `/actions/${path}`,
      json,
      writes: true,
    })
    return [
      run('row/restock', { ids, input: { quantity: 5 } }),
      run('bulk/publish', { ids }),
      run('bulk/publish', { matching }),
      run('row/delete', { ids }),
      run('bulk/delete', { ids }),
      run('bulk/delete', { matching }),
    ]
  },
  'fields.options': () => [
    { method: 'get', path: '/fields/category/options' },
    { method: 'get', path: '/fields/tags/options' },
  ],
  'filters.options': () => [{ method: 'get', path: '/filters/category/options' }],
}

const JSON_ROUTES = ['actions.run', 'fields.options', 'filters.options']

function send(client: ApiClient, call: Call, user: User | null) {
  let request = client[call.method](`${PRODUCTS}${call.path}`).withCsrfToken().redirects(0)
  if (user) request = request.loginAs(user)
  // Pages are asked for as Inertia does; the rest as fetch() does
  const page = !/^\/(actions|fields|filters)\//.test(call.path)
  if (page) request = request.withInertia()
  return call.json ? request.json(call.json) : request
}

const labels = (navigation: { items: { label: string }[] }[]) =>
  navigation.flatMap((group) => group.items.map((item) => item.label))

test.group('Admin / a broken resource, on every route (#128)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('the routes below are all of them', ({ assert }) => {
    const names = Object.values(router.toJSON())
      .flat()
      .map((route) => route.name ?? '')
      .filter((name) => name.startsWith('azu.resources.'))
      .map((name) => name.slice('azu.resources.'.length))
    // A new route needs a request in ROUTES, so it's tested too
    assert.sameMembers([...new Set(names)], Object.keys(ROUTES))
    const prefixed = Object.values(router.toJSON())
      .flat()
      .filter((route) => route.pattern.startsWith('/admin/resources/'))
    assert.isTrue(prefixed.every((route) => route.name?.startsWith('azu.resources.')))
  })

  for (const [route, calls] of Object.entries(ROUTES)) {
    test(`${route}: opens when the resource works; when it doesn't, a 500 that reads and writes nothing`, async ({
      client,
      assert,
      cleanup,
    }) => {
      const admin = await createUser('admin')
      const staff = await createUser('staff')
      let ran = 0
      const spied = {
        policy: AdminsListProducts,
        query: (query: any) => {
          ran++
          return query.preload('category')
        },
        actions: [
          action
            .bulk('publish')
            .ability('publish')
            .handle(async (products: Product[]) => {
              ran++
              for (const product of products) await product.merge({ status: 'published' }).save()
            }),
          action
            .row('restock')
            .ability('restock')
            .handle(async (product: Product) => {
              ran++
              await product.merge({ stock: product.stock + 5 }).save()
            }),
        ],
      }

      // The same requests to one that works, so the ones below test something
      await withResources({ products: [copyResource(productResource, spied)] }, cleanup)
      for (const index of calls(await catalog()).keys()) {
        // Its own product each, since some delete it
        const call = calls(await catalog())[index]
        const before = await stored()
        const response = await send(client, call, admin)
        assert.isBelow(response.status(), 400, `${call.method} ${call.path}`)
        const changed = before !== (await stored())
        assert.equal(changed, Boolean(call.writes), `${call.method} ${call.path}`)
      }

      ran = 0
      const broken = copyResource(productResource, { ...spied, filters: twice })
      await withResources({ products: [broken] }, cleanup)
      for (const call of calls(await catalog())) {
        const name = `${call.method} ${call.path}`
        const before = await stored()

        const response = await send(client, call, admin)
        assert.equal(response.status(), 500, name)
        if (JSON_ROUTES.includes(route)) {
          const { message, error } = response.body()
          assert.match(message, /^The Products resource can't be used until/, name)
          assert.equal(error, message)
        } else {
          response.assertInertiaComponent('azu/errors/screen')
          const { screen, problems } = response.body().props
          assert.equal(screen.label, 'Products')
          assert.lengthOf(problems, 1)
          assert.include(problems[0], TWICE)
        }

        // Fails the policy's viewList: forbidden, and nothing about why
        const forbidden = await send(client, call, staff)
        assert.equal(forbidden.status(), 403, name)
        assert.notInclude(forbidden.text(), 'isFeatured')

        // Outside the access gate: not even that the resource exists
        for (const user of [null, await createUser('customer')]) {
          const outside = await send(client, call, user)
          assert.notInclude([200, 500], outside.status(), name)
          assert.notInclude(outside.text(), 'isFeatured')
        }

        assert.equal(await stored(), before, name)
      }
      assert.equal(ran, 0, 'no hook or handler ran')
    })
  }
})

test.group('Admin / a broken resource (#128)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test("it isn't in the navigation, and the rest of the panel and the public site carry on", async ({
    client,
    assert,
    cleanup,
  }) => {
    const admin = await createUser('admin')
    await withResources({ products: [copyResource(productResource, { filters: twice })] }, cleanup)

    const response = await client.get('/admin/resources/tags').loginAs(admin).withInertia()
    response.assertStatus(200)
    const shown = labels(response.body().props.azu.navigation)
    assert.notInclude(shown, 'Products')
    assert.includeMembers(shown, ['Tags', 'Categories', 'Orders'])
    const site = await client.get('/')
    site.assertStatus(200)
  })

  test('its page lists every problem, not only the first', async ({ client, assert, cleanup }) => {
    const admin = await createUser('admin')
    const broken = copyResource(productResource, {
      filters: [...twice, filter.custom('Sort', () => {})],
      actions: [action.row('delete').handle(() => {})],
    })
    await withResources({ products: [broken] }, cleanup)
    const response = await client.get(PRODUCTS).loginAs(admin).withInertia()
    response.assertStatus(500)
    const { problems } = response.body().props
    assert.lengthOf(problems, 3)
    for (const message of [TWICE, 'filter named "sort"', 'action named "delete"']) {
      assert.include(problems.join('\n'), message)
    }
  })

  test('without a usable policy, only Azu’s own message shows', async ({
    client,
    assert,
    cleanup,
  }) => {
    // What the loader makes of a file that throws
    const { constructor } = productResource as unknown as {
      constructor: {
        broken(model: string, message: string, cause: unknown): typeof productResource
      }
    }
    const standIn = constructor.broken(
      'Product',
      "product_resource.ts couldn't be loaded",
      new Error('password=hunter2')
    )
    await withResources({ products: [standIn as never] }, cleanup)

    const staff = await createUser('staff')
    const page = await client.get(PRODUCTS).loginAs(staff).withInertia()
    page.assertStatus(500)
    assert.deepEqual(page.body().props.problems, ["product_resource.ts couldn't be loaded"])
    assert.notInclude(page.text(), 'hunter2')
    const html = await client.get(PRODUCTS).loginAs(staff)
    assert.notInclude(html.text(), 'hunter2')

    // Still behind the access gate
    const customer = await createUser('customer')
    const outside = await client.get(PRODUCTS).loginAs(customer).redirects(0)
    assert.notInclude(outside.text(), 'product_resource')
  })

  test('two of one name: neither opens, and both policies must allow the message', async ({
    client,
    assert,
    cleanup,
  }) => {
    const admin = await createUser('admin')
    const staff = await createUser('staff')
    const { product } = await catalog()
    // The first allows staff; the second doesn't
    const registry = await withResources(
      {
        products: [
          copyResource(productResource),
          copyResource(productResource, { policy: AdminsListProducts }),
        ],
      },
      cleanup
    )
    assert.isUndefined(registry.get('products'))

    for (const path of ['', `/${product.id}`, `/${product.id}/edit`]) {
      const response = await client.get(`${PRODUCTS}${path}`).loginAs(admin).withInertia()
      response.assertStatus(500)
      const { problems } = response.body().props
      assert.lengthOf(problems, 1)
      assert.include(problems[0], 'Two admin resources are named "products"')
      const forbidden = await client.get(`${PRODUCTS}${path}`).loginAs(staff).withInertia()
      forbidden.assertStatus(403)
    }
    const removed = await client
      .post(`${PRODUCTS}/actions/row/delete`)
      .loginAs(admin)
      .withCsrfToken()
      .json({ ids: [product.id] })
    removed.assertStatus(500)
    assert.exists(await Product.find(product.id))
  })

  test('without Drive, only resources with file or image fields stop opening', async ({
    client,
    assert,
    cleanup,
  }) => {
    const admin = await createUser('admin')
    await withResources({}, cleanup, { hasDrive: false })
    const products = await client.get(PRODUCTS).loginAs(admin).withInertia()
    products.assertStatus(500)
    assert.include(
      products.body().props.problems[0],
      '("thumbnail"), which store uploads with Drive'
    )
    for (const name of ['tags', 'categories', 'orders', 'coupons']) {
      const response = await client.get(`/admin/resources/${name}`).loginAs(admin).withInertia()
      response.assertStatus(200)
    }
  })

  test('a broken home resource: its page for those who may list it, else the welcome page', async ({
    client,
    cleanup,
  }) => {
    const admin = await createUser('admin')
    const staff = await createUser('staff')
    withHome({ resource: 'products' }, cleanup)
    await withResources(
      { products: [copyResource(productResource, { policy: AdminsListProducts, filters: twice })] },
      cleanup
    )
    const redirected = await client.get('/admin').loginAs(admin).withInertia().redirects(0)
    redirected.assertStatus(302)
    redirected.assertHeader('location', PRODUCTS)
    const welcome = await client.get('/admin').loginAs(staff).withInertia()
    welcome.assertStatus(200)
    welcome.assertInertiaComponent('azu/dashboard')
  })

  test('azu:doctor reports every problem of every resource at once, and exits with 1', async ({
    assert,
    cleanup,
  }) => {
    await withResources(
      {
        products: [copyResource(productResource, { filters: twice })],
        orders: [
          copyResource(orderResource, { actions: [action.row('delete').handle(() => {})] }),
          copyResource(orderResource),
        ],
      },
      cleanup,
      { hasDrive: false }
    )
    await ace.boot()
    ace.ui.switchMode('raw')
    cleanup(() => ace.ui.switchMode('normal'))
    const command = await ace.create(await ace.find('azu:doctor'), [])
    await command.exec()
    const output = command.logger
      .getLogs()
      .map((log: { message: string }) => log.message)
      .join('\n')
    for (const message of [
      `products: Resource "products" ${TWICE}`,
      'which store uploads with Drive',
      'orders: Resource "orders" declares an action named "delete"',
      'Two admin resources are named "orders"',
    ]) {
      assert.include(output, message)
    }
    assert.equal(command.exitCode, 1)
  })

  test('a widget that reads one says so, and the others work', async ({
    client,
    assert,
    cleanup,
  }) => {
    const admin = await createUser('admin')
    const staff = await createUser('staff')
    const broken = copyResource(productResource, { policy: AdminsListProducts, filters: twice })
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
    const open = async (user: User) => {
      const page = await client.get('/admin/screens/stock').loginAs(user).withInertia()
      page.assertStatus(200)
      const { widgets } = page.body().props
      const data: Record<string, unknown> = {}
      for (const { key, label } of widgets) {
        const partial = await client
          .get('/admin/screens/stock')
          .loginAs(user)
          .withInertiaPartialReload('azu/screen', [key])
        data[label] = partial.body().props[key]
      }
      return data
    }

    const cards = await open(admin)
    assert.deepEqual(cards.Products, {
      status: 'error',
      message: "The Products resource's configuration needs fixing",
    })
    assert.equal((cards.Orders as { status: string }).status, 'ok')
    // Staff can't list products, or orders: they aren't told about either
    assert.deepEqual(await open(staff), {})
  })
})

test.group('Admin / relations to a broken resource (#128)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  const slugs = [filter.boolean('slug'), filter.boolean('slug')]
  const breakRelated = () => ({
    categories: [copyResource(categoryResource, { filters: slugs })],
    tags: [copyResource(tagResource, { filters: slugs })],
  })
  const tagIds = async (product: Product) => {
    const tags = await product.related('tags').query()
    return tags.map((tag) => tag.id)
  }

  test('the edit form says so, read-only, and a save keeps the values', async ({
    client,
    assert,
    cleanup,
  }) => {
    const admin = await createUser('admin')
    const data = await catalog()
    const { product, category, tag } = data
    const other = await Category.create({ name: 'Garden', slug: `g-${unique()}` })
    await withResources(breakRelated(), cleanup)

    const edit = `${PRODUCTS}/${product.id}/edit`
    const form = await client.get(edit).loginAs(admin).withInertia()
    form.assertStatus(200)
    const fields = form.body().props.form.fields as Record<string, unknown>[]
    for (const [name, label] of [
      ['category', 'Categories'],
      ['tags', 'Tags'],
    ]) {
      const shown = fields.find((item) => item.name === name)!
      assert.isTrue(shown.readOnly)
      assert.isNull(shown.optionsUrl)
      assert.match(
        shown.readOnlyReason as string,
        new RegExp(`^The ${label} resource can't open until its configuration is fixed`)
      )
    }

    // What a browser sends (nothing for a read-only field), an attempt to
    // clear both, and an attempt to change them
    for (const [index, sent] of [
      {},
      { categoryId: null, tagIds: [] },
      { categoryId: other.id, tagIds: [] },
    ].entries()) {
      const name = `Renamed ${index}`
      const saved = await client
        .put(edit)
        .loginAs(admin)
        .withInertia()
        .withCsrfToken()
        .json({ ...values(data), categoryId: undefined, tagIds: undefined, ...sent, name })
        .redirects(0)
      saved.assertStatus(303)
      await product.refresh()
      assert.equal(product.name, name)
      assert.equal(product.categoryId, category.id)
      assert.deepEqual(await tagIds(product), [tag.id])
    }

    // Their options are closed
    for (const name of ['fields/category', 'fields/tags', 'filters/category']) {
      const options = await client.get(`${PRODUCTS}/${name}/options`).loginAs(admin)
      options.assertStatus(403)
    }
  })

  test('the detail page and the list say so, or leave it out, and work', async ({
    client,
    assert,
    cleanup,
  }) => {
    const admin = await createUser('admin')
    const { product, category } = await catalog()
    await withResources(breakRelated(), cleanup)

    const show = await client.get(`${PRODUCTS}/${product.id}`).loginAs(admin).withInertia()
    show.assertStatus(200)
    const { fields, record } = show.body().props
    const problem = (name: string) =>
      fields.find((item: { name: string }) => item.name === name).problem
    assert.match(problem('category'), /^The Categories resource can't open/)
    assert.match(problem('tags'), /^The Tags resource can't open/)
    assert.isNull(problem('name'))
    // The record is still named, without a link to a page that can't open
    assert.deepInclude(record.values.category, { id: category.id, title: 'Kitchen', href: null })
    assert.deepEqual(record.values.tags, [])

    const list = await client.get(PRODUCTS).loginAs(admin).withInertia()
    list.assertStatus(200)
    const names = list.body().props.list.filters.map((item: { name: string }) => item.name)
    assert.notInclude(names, 'category')
    assert.include(names, 'status')
  })

  test("a hasMany table says so in place of its rows; a user who can't list them sees nothing", async ({
    client,
    assert,
    cleanup,
  }) => {
    const admin = await createUser('admin')
    const staff = await createUser('staff')
    const { category } = await catalog()
    const broken = copyResource(productResource, { policy: AdminsListProducts, filters: twice })
    class StaffViewCategories extends CategoryPolicy {
      view() {
        return true
      }
    }
    await withResources(
      {
        products: [broken],
        categories: [copyResource(categoryResource, { policy: StaffViewCategories })],
      },
      cleanup
    )

    const relations = async (user: User) => {
      const response = await client
        .get(`/admin/resources/categories/${category.id}`)
        .loginAs(user)
        .withInertia()
      response.assertStatus(200)
      return response.body().props.relations
    }
    const [table] = await relations(admin)
    assert.match(table.problem, /^The Products resource can't open .* so this can't be shown\.$/)
    assert.deepEqual(table.rows, [])
    assert.deepEqual(await relations(staff), [])
  })

  test("a user who can't list the related resource isn't told about its configuration", async ({
    client,
    assert,
    cleanup,
  }) => {
    class NoCategories extends CategoryPolicy {
      viewList() {
        return false
      }
    }
    class NoTags extends TagPolicy {
      viewList() {
        return false
      }
    }
    const staff = await createUser('staff')
    const { product, tag } = await catalog()
    await withResources(
      {
        categories: [copyResource(categoryResource, { policy: NoCategories, filters: slugs })],
        tags: [copyResource(tagResource, { policy: NoTags, filters: slugs })],
      },
      cleanup
    )
    const form = await client.get(`${PRODUCTS}/${product.id}/edit`).loginAs(staff).withInertia()
    form.assertStatus(200)
    assert.notInclude(form.text(), 'configuration')
    const tags = form
      .body()
      .props.form.fields.find((item: { name: string }) => item.name === 'tags')
    assert.isTrue(tags.readOnly)
    assert.equal(tags.readOnlyReason, "This can't be shown right now.")
    assert.deepEqual(await tagIds(product), [tag.id])
  })

  test("the create form says why it can't be picked; without one, the validator refuses", async ({
    client,
    assert,
    cleanup,
  }) => {
    const admin = await createUser('admin')
    const data = await catalog()
    await withResources(breakRelated(), cleanup)
    const form = await client.get(`${PRODUCTS}/create`).loginAs(admin).withInertia()
    form.assertStatus(200)
    const category = form
      .body()
      .props.form.fields.find((item: { name: string }) => item.name === 'category')
    assert.isTrue(category.readOnly)
    assert.match(category.readOnlyReason, /^The Categories resource can't open/)

    const before = await stored()
    const refused = await client
      .post(`${PRODUCTS}/create`)
      .loginAs(admin)
      .withInertia()
      .withCsrfToken()
      .json({ ...values(data), sku: `N-${unique()}` })
    refused.assertStatus(422)
    assert.property(refused.body().props.errors, 'categoryId')
    assert.equal(await stored(), before)
  })
})
