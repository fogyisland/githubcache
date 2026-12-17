// Load test: submit 500 GitHub repo lookups (400 real + 100 fake not-found)
// and observe scheduler behaviour. Mirrors scripts/load-100.mjs but with
// a much larger payload and timing telemetry per batch.
//
//   node scripts/load-500.mjs
//
// Captures per-batch start/end timestamps so we can answer
// "how long does it take for a freshly-submitted repo to reach
// fetch_status=ok in the DB?"
import { setTimeout as wait } from 'node:timers/promises';
import { PrismaClient } from '@prisma/client';

const BASE = process.env.BASE ?? 'http://localhost:5002';
const KEY = process.env.API_KEY ?? 'ghc_live_105298c4b164654d6cdb710abf4bcf2e';
const COOKIE = process.env.COOKIE ?? 'ghc_setup_done=1';

const REAL_REPOS = [
  // JS / TS frontend
  'facebook/react', 'vuejs/vue', 'angular/angular', 'sveltejs/svelte',
  'vuejs/core', 'nuxt/nuxt', 'remix-run/remix', 'preactjs/preact',
  'solidjs/solid', 'lit/lit', 'alpinejs/alpine', 'stimulusjs/stimulus',
  'aurelia/framework', 'emberjs/ember.js', 'polymer/polymer', 'riotjs/riot',
  'withastro/astro', 'gatsbyjs/gatsby', 'vuejs/pinia', 'reduxjs/redux',
  'mobxjs/mobx', 'jaredpalmer/formik', 'react-hook-form/react-hook-form', 'tanstack/query',
  'vercel/next.js', 'vercel/swr', 'vercel/commerce', 'blitz-js/blitz',
  'nrwl/nx', 'tldraw/tldraw', 'excalidraw/excalidraw', 'codesandbox/codesandbox-client',
  'storybookjs/storybook', 'cypress-io/cypress', 'playwright-community/playwright', 'microsoft/playwright',
  'puppeteer/puppeteer', 'webdriverio/webdriverio', 'nightwatchjs/nightwatch', 'testing-library/react-testing-library',
  'testing-library/dom-testing-library', 'enzymejs/enzyme', 'vitest-dev/vitest', 'jestjs/jest',
  'mochajs/mocha', 'avajs/ava', 'tapjs/node-tap', 'qunitjs/qunit',
  'eslint/eslint', 'prettier/prettier', 'rome/tools', 'biomejs/biome',
  'denoland/deno', 'oven-sh/bun', 'nodejs/node', 'tj/n',

  // Typescript & build tools
  'microsoft/TypeScript', 'babel/babel', 'swc-project/swc', 'evanw/esbuild',
  'rolldown/rolldown', 'vitejs/vite', 'webpack/webpack', 'parcel-bundler/parcel',
  'rollup/rollup', 'pugjs/pug', 'sparrow-js/sparrow', 'lerna/lerna',
  'pnpm/pnpm', 'yarnpkg/berry', 'npm/cli', 'microsoft/rushstack',

  // Editors / IDEs
  'microsoft/vscode', 'JetBrains/intellij-community', 'JetBrains/kotlin', 'eclipse-theia/theia',
  'VSCodium/vscodium', 'atom/atom', 'sublimehq/sublime_text', 'neovim/neovim',
  'vim/vim', 'emacs-mirror/emacs', 'xi-editor/xi-editor', 'lapce/lapce',
  'zed-industries/zed', 'helix-editor/helix', 'tree-sitter/tree-sitter', 'microsoft/terminal',
  'wez/wezterm', 'tmux/tmux', 'zsh-users/zsh-syntax-highlighting', 'zsh-users/zsh-autosuggestions',
  'ohmyzsh/ohmyzsh', 'romkatv/powerlevel10k', 'starship/starship', 'fish-shell/fish-shell',
  'nushell/nushell', 'xonsh/xonsh', 'pwmt/zsh', 'sorin/bond',

  // Browsers / engines
  'v8/v8', 'chromium/chromium', 'mozilla/gecko-dev', 'webkit/webkit',
  'WebAssembly/spec', 'bytecodealliance/wasmtime', 'bytecodealliance/wasm-bindgen', 'wasmCloud/wasmCloud',
  'tc39/ecma262', 'tc39/proposals', 'tc39/test262', 'eslint-community/eslint-utils',
  'nodejs/llparse', 'nodejs/llhttp', 'nodejs/nodeguide', 'indutny/node-spdy',

  // Python
  'python/cpython', 'django/django', 'pallets/flask', 'fastapi/fastapi',
  'tiangolo/sqlmodel', 'encode/uvicorn', 'encode/starlette', 'encode/httpx',
  'pydantic/pydantic', 'sqlalchemy/sqlalchemy', 'alembic/alembic', 'celery/celery',
  'redis/redis-py', 'pika/pika', 'gevent/gevent', 'gunicorn/gunicorn',
  'uvicorn/uvicorn', 'sanic-org/sanic', 'tornadoweb/tornado', 'aio-libs/aiohttp',
  'encode/databases', 'pandas-dev/pandas', 'numpy/numpy', 'scikit-learn/scikit-learn',
  'scipy/scipy', 'matplotlib/matplotlib', 'seaborn/seaborn', 'plotly/plotly.py',
  'bokeh/bokeh', 'streamlit/streamlit', 'gradio-app/gradio', 'voila-dashboards/voila',
  'jupyter/notebook', 'jupyterlab/jupyterlab', 'jupyterlite/jupyterlite', 'voxel51/fiftyone',

  // ML / AI
  'pytorch/pytorch', 'tensorflow/tensorflow', 'keras-team/keras', 'google/jax',
  'huggingface/transformers', 'huggingface/datasets', 'huggingface/accelerate', 'huggingface/diffusers',
  'mlflow/mlflow', 'kubeflow/kubeflow', 'ray-project/ray', 'apache/spark',
  'dask/dask', 'modin-project/modin', 'polars/polars', 'vaexio/vaex',
  'catboost/catboost', 'dmlc/xgboost', 'dmlc/lightgbm', 'apache/mxnet',
  'PaddlePaddle/Paddle', 'onnx/onnx', 'onnxruntime/onnxruntime', 'Tencent/ncnn',
  'openvinotoolkit/openvino', 'tensorflow/tfjs', 'ml5js/ml5-library', 'transformerlab/transformerlab-app',

  // Go
  'golang/go', 'gin-gonic/gin', 'labstack/echo', 'gofiber/fiber',
  'valyala/fasthttp', 'gohugoio/hugo', 'spf13/cobra', 'spf13/viper',
  'junegunn/fzf', 'restic/restic', 'rclone/rclone', 'derailed/k9s',
  'fluxcd/flux2', 'argoproj/argo-cd', 'traefik/traefik', 'caddyserver/caddy',
  'etcd-io/etcd', 'hashicorp/consul', 'hashicorp/vault', 'hashicorp/nomad',
  'hashicorp/packer', 'hashicorp/boundary', 'hashicorp/waypoint', 'stretchr/testify',

  // Rust
  'rust-lang/rust', 'tokio-rs/tokio', 'actix/actix-web', 'gfx-rs/wgpu',
  'bevyengine/bevy', 'amethyst/amethyst', 'seanmonstar/warp', 'hyperium/hyper',
  'rust-lang/cargo', 'rust-lang/rustfmt', 'rust-lang/rust-clippy', 'rust-lang/rustup',
  'serde-rs/serde', 'serde-rs/json', 'tokio-rs/axum', 'tower-rs/tower',
  'denoland/deno_lint', 'rust-lang/mdBook', 'rust-lang-nursery/mdBook', 'rust-lang-nursery/rust-cookbook',
  'sharkdp/fd', 'sharkdp/ripgrep', 'sharkdp/bat', 'BurntSushi/ripgrep',
  'starship/starship-rs', 'rome/rome-tools', 'paritytech/polkadot', 'solana-labs/solana',
  'near/nearcore', 'libp2p/rust-libp2p', 'libra/libra', 'diem/diem',

  // Java / Kotlin / JVM
  'openjdk/jdk', 'eclipse-openj9/openj9', 'eclipse/jetty.project', 'eclipse-temurin/temurin-build',
  'JetBrains/kotlin', 'kotlinx/kotlinx.coroutines', 'square/okhttp', 'square/retrofit',
  'square/moshi', 'square/leakcanary', 'square/picasso', 'google/guava',
  'google/gson', 'apache/commons-lang', 'spring-projects/spring-boot', 'spring-projects/spring-framework',
  'micronaut-projects/micronaut-core', 'quarkusio/quarkus', 'gradle/gradle', 'sbt/sbt',
  'maven/maven', 'bazelbuild/bazel', 'pantsbuild/pants', 'scoverage/scalac-scoverage-plugin',

  // K8s / containers / devops
  'kubernetes/kubernetes', 'k3s-io/k3s', 'kubernetes-sigs/kustomize', 'kubernetes-sigs/kubebuilder',
  'kubernetes/dashboard', 'kubernetes/ingress-nginx', 'containerd/containerd', 'moby/moby',
  'docker/compose', 'docker/cli', 'containers/podman', 'containers/buildah',
  'openshift/origin', 'rancher/rancher', 'portainer/portainer', 'hashicorp/terraform',
  'pulumi/pulumi', 'spacelift-io/spacelift', 'ansible/ansible', 'saltstack/salt',
  'chef/chef', 'puppetlabs/puppet', 'cloudflare/cfssl', 'stephenh/shelljs',

  // Observability / monitoring
  'elastic/elasticsearch', 'elastic/kibana', 'elastic/logstash', 'elastic/beats',
  'grafana/grafana', 'prometheus/prometheus', 'thanos-io/thanos', 'cortexproject/cortex',
  'jaegertracing/jaeger', 'open-telemetry/opentelemetry-go', 'open-telemetry/opentelemetry-collector', 'open-telemetry/opentelemetry-java',
  'fluent/fluentd', 'fluent/fluent-bit', 'vectordotdev/vector', 'rsyslog/rsyslog',
  'sentry/sentry', 'getsentry/sentry-javascript', 'getsentry/sentry-react-native', 'openobserve/openobserve',
  'logflare/logflare', 'highlight/highlight', 'honeycombio/honeycomb-kubernetes-agent', 'chronosphereio/chronosphere-mcp',

  // Databases
  'mongodb/mongo', 'percona/percona-server-mongodb', 'redis/redis', 'redis/redis-cluster',
  'keydb/keydb', 'dragonflydb/dragonfly', 'microsoft/garnet', 'memcached/memcached',
  'apache/cassandra', 'scylladb/scylla', 'apache/hbase', 'yugabyte/yugabyte-db',
  'cockroachdb/cockroach', 'questdb/questdb', 'apache/druid', 'apache/pinot',
  'ClickHouse/ClickHouse', 'apache/kudu', 'tigerbeetle/tigerbeetle', 'apache/arrow',
  'duckdb/duckdb', 'apache/calcite', 'trinodb/trino', 'prestodb/presto',
  'apache/hive', 'apache/spark', 'apache/flink', 'apache/beam',
  'timescale/timescaledb', 'electric-sql/electric', 'supabase/supabase', 'neondatabase/neon',

  // Message queues
  'apache/kafka', 'apache/pulsar', 'apache/rocketmq', 'confluentinc/ksql',
  'rabbitmq/rabbitmq-server', 'nats-io/nats-server', 'zeromq/libzmq', 'temporalio/temporal',
  'elastic/celerybeat', 'jbangdev/jbang', 'bullmq/bullmq', 'taskforcesh/bullmq',
  'airbytehq/airbyte', 'estuary/flow', 'segmentio/kafka-go', 'twmb/franz-go',

  // Web servers / proxies
  'nginx/nginx', 'apache/httpd', 'envoyproxy/envoy', 'haproxy/haproxy',
  'caddyserver/caddy', 'traefik/traefik', 'varnishcache/varnish-cache', 'openresty/openresty',
  'jsdelivr/jsdelivr', 'cloudflare/boringtun', 'juanfont/headscale', 'tailscale/tailscale',

  // Networking / TLS
  'openssl/openssl', 'wg-easy/wg-easy', 'netbirdio/netbird', 'nebula-sync/nebula',
  'istio/istio', 'linkerd/linkerd2', 'cilium/cilium', 'calico/cni-plugin',
  'flannel-io/flannel', 'kubevirt/kubevirt', 'knative/serving', 'crossplane/crossplane',

  // Cloud / IaC
  'aws/aws-cli', 'aws/aws-sdk-go', 'aws/aws-sdk-js', 'aws/aws-sdk-rust',
  'awslabs/aws-sdk-rust', 'terraform-aws-modules/terraform-aws-eks', 'pulumi/pulumi-aws', 'gcp-sdk/google-cloud-rust',
  'Azure/azure-sdk-for-js', 'Azure/azure-cli', 'azure/azure-sdk-for-go', 'Azure/azure-sdk-for-python',
  'digitalocean/godo', 'linode/linode-api-docs', 'hashicorp/terraform-provider-aws', 'mongodb/terraform-provider-mongodbatlas',

  // CI / CD
  'actions/toolkit', 'actions/runner', 'circleci/circleci-docs', 'jenkinsci/jenkins',
  'dagger/dagger', 'garden-io/garden', 'earthly/earthly', 'skaffold/skaffold',
  'werf/werf', 'okteto/okteto', 'tilt-dev/tilt', 'argoproj/argo-workflows',

  // CMS / blogs
  'ghost/ghost', 'wordpress/wordpress', 'grav/grav', 'sulu/sulu',
  'strapi/strapi', 'directus/directus', 'payloadcms/payload', 'keystonejs/keystone',
  'netlify/netlify-cms', 'sanity-io/sanity', 'prismicio/prismic-react', 'builderio/builder',

  // Auth / security
  'auth0/auth0.js', 'okta/okta-auth-js', 'supabase/auth', 'clerk/javascript',
  'keycloak/keycloak', 'ory/kratos', 'ory/hydra', 'oauth-xx/oauth2',
  'nextauthjs/next-auth', 'lucia-auth/lucia', 'better-auth/better-auth', 'logto-io/logto',
  'snyk/snyk', 'trufflesecurity/trufflehog', 'gitleaks/gitleaks', 'returntocorp/semgrep',

  // Frontend UI / docs
  'tailwindlabs/tailwindcss', 'shadcn-ui/ui', 'radix-ui/primitives', 'chakra-ui/chakra-ui',
  'mui/material-ui', 'ant-design/ant-design', 'mantinedev/mantine', 'arco-design/arco-design',
  'floating-ui/floating-ui', 'downshift-js/downshift', 'react-aria/react-aria', 'react-spectrum/react-spectrum',
  'primer/css', 'primer/react', 'github/docs', 'vitejs/vite-docs',
  'microsoft/fluentui', 'elastic/eui', 'grafana/grafana-ui', 'pingcap/ossinsight',

  // Mobile
  'flutter/flutter', 'dart-lang/sdk', 'expo/expo', 'react-native-community/react-native',
  'facebook/react-native', 'invertase/react-native-firebase', 'wix/react-native-ui-lib', 'nativewind/nativewind',
  'ionic-team/ionic-framework', 'capacitor-community/capacitor', 'ionic-team/capacitor-plugins', 'ionic-team/stencil',
  'tannerlinsley/react-native-mmkv', 'mrousavy/react-native-vision-camera', 'brentvatne/react-native-gesture-handler', 'software-mansion/react-native-reanimated',

  // Misc
  'tldr-pages/tldr', 'denisidoro/navi', 'cheat/cheat', 'jarun/nnn',
  'ranger/ranger', 'midnight-commander/mc', 'lycheeverse/lychee', 'sharkdp/hyperfine',
  'denoland/deno_std', 'std-lib/std', 'lovell/sharp', 'imagemin/imagemin',
];

// 100 fake-but-plausible names — most will 404, a handful might exist.
// All share the `zzz-fake-` prefix so they're easy to find in /admin/repositories.
const FAKE_REPOS = Array.from({ length: 100 }, (_, i) => {
  const n = String(i + 1).padStart(3, '0');
  return `zzz-fake-loadtest-${n}/zzz-fake-loadtest-${n}`;
});

// Sanity dedupe
const allRepos = [...REAL_REPOS, ...FAKE_REPOS];
const seen = new Set();
const unique = allRepos.filter((r) => {
  if (seen.has(r)) return false;
  seen.add(r);
  return true;
});
const realSet = new Set(REAL_REPOS);
const fakeSet = new Set(FAKE_REPOS);

const prisma = new PrismaClient();

async function getStats(label) {
  const [repos, jobsByStatus] = await Promise.all([
    prisma.repository.count(),
    prisma.refreshJob.groupBy({ by: ['status'], _count: true }),
  ]);
  const totalJobs = jobsByStatus.reduce((s, g) => s + g._count, 0);
  const byFetch = await prisma.repository.groupBy({
    by: ['fetchStatus'],
    _count: true,
  });
  console.log(
    `[${label}] repos=${repos} jobs=${totalJobs} (${jobsByStatus.map((g) => g.status + '=' + g._count).join(',')}) fetch=${byFetch.map((g) => g.fetchStatus + '=' + g._count).join(',')}`
  );
}

async function probeOne(owner, name) {
  const url = `${BASE}/api/v1/repos/${owner}/${name}`;
  const t0 = Date.now();
  try {
    const r = await fetch(url, {
      headers: { 'x-api-key': KEY, cookie: COOKIE, accept: 'application/json' },
    });
    const body = await r.text();
    let parsed = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      /* not json */
    }
    return {
      repo: `${owner}/${name}`,
      status: r.status,
      fetchStatus: parsed?.fetch_status ?? null,
      found: parsed?.found ?? null,
      expectedAt: parsed?.expected_at ?? null,
      ms: Date.now() - t0,
      bytes: body.length,
    };
  } catch (err) {
    return { repo: `${owner}/${name}`, status: 0, error: err.message, ms: Date.now() - t0 };
  }
}

async function main() {
  const T_OVERALL_START = Date.now();
  console.log(`#total repos in list: ${unique.length} (real=${realSet.size} fake=${fakeSet.size})`);
  await getStats('BEFORE');

  console.log(`\n=== Phase 1: hammer ${unique.length} endpoints in parallel ===`);
  const concurrency = 4;
  const results = [];
  const batchStartTimes = [];
  const phaseStart = Date.now();
  for (let i = 0; i < unique.length; i += concurrency) {
    const batch = unique.slice(i, i + concurrency);
    batchStartTimes.push({ idx: Math.floor(i / concurrency) + 1, t0: Date.now() });
    const batchResults = await Promise.all(batch.map((r) => probeOne(...r.split('/'))));
    results.push(...batchResults);
    const lastR = batchResults.at(-1);
    console.log(
      `  batch ${Math.floor(i / concurrency) + 1}/${Math.ceil(unique.length / concurrency)} done — last: ${lastR?.status}/${lastR?.fetchStatus ?? lastR?.error ?? '?'}`
    );
    await wait(200);
  }
  const phaseEnd = Date.now();

  // Tally
  const byStatus = {};
  const byFetch = {};
  let pending202 = 0;
  let immediate200 = 0;
  let notFound404 = 0;
  for (const r of results) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    if (r.fetchStatus) byFetch[r.fetchStatus] = (byFetch[r.fetchStatus] ?? 0) + 1;
    if (r.status === 202) pending202++;
    if (r.status === 200) immediate200++;
    if (r.status === 404) notFound404++;
  }
  console.log('\n=== Phase 1 results ===');
  console.log('HTTP statuses:', byStatus);
  console.log('fetch_status:', byFetch);
  console.log(
    `submissions: ${immediate200} immediate-200 (cached), ${pending202} 202-pending (queue), ${notFound404} 404`
  );
  const totalMs = results.reduce((s, r) => s + (r.ms ?? 0), 0);
  console.log(
    `latency: total ${totalMs}ms, avg ${(totalMs / results.length).toFixed(1)}ms, max ${Math.max(...results.map((r) => r.ms ?? 0))}ms`
  );
  console.log(
    `phase 1 wall-clock: ${((phaseEnd - phaseStart) / 1000).toFixed(1)}s (${((phaseEnd - T_OVERALL_START) / 1000).toFixed(1)}s elapsed overall)`
  );

  await getStats('AFTER PHASE 1');

  // === Phase 2: poll until queue drains ===
  console.log(`\n=== Phase 2: poll until queue drains (max 10 min) ===`);
  const pollStart = Date.now();
  let prevPending = -1;
  let prevOk = -1;
  let lastReportSec = 0;
  for (let sec = 0; sec < 600; sec += 5) {
    await wait(5000);
    const elapsed = ((Date.now() - pollStart) / 1000).toFixed(0);
    const [pending, ok] = await Promise.all([
      prisma.refreshJob.count({ where: { status: 'pending' } }),
      prisma.refreshJob.count({ where: { status: 'done' } }),
    ]);
    const inProgress = await prisma.refreshJob.count({ where: { status: 'in_progress' } });
    const failed = await prisma.refreshJob.count({ where: { status: 'failed' } });
    const reposOk = await prisma.repository.count({ where: { fetchStatus: 'ok' } });
    if (sec === 0 || pending !== prevPending || ok !== prevOk || sec - lastReportSec >= 30) {
      console.log(
        `  +${elapsed}s: pending=${pending} in_progress=${inProgress} done=${ok} failed=${failed} repos_ok=${reposOk}`
      );
      prevPending = pending;
      prevOk = ok;
      lastReportSec = sec;
    }
    if (pending === 0 && inProgress === 0) {
      console.log('  queue drained — stopping wait early');
      break;
    }
  }
  await getStats('FINAL');

  // Sample: how long from submission to fetch_status=ok for a fresh repo?
  console.log(`\n=== Phase 3: sample freshly-stored repos ===`);
  const sampleRows = await prisma.repository.findMany({
    where: {
      fetchStatus: 'ok',
      owner: { in: [...realSet].map((r) => r.split('/')[0]).filter(Boolean) },
    },
    orderBy: { lastFetchedAt: 'desc' },
    take: 10,
    select: {
      owner: true,
      name: true,
      fetchStatus: true,
      createdAt: true,
      lastFetchedAt: true,
    },
  });
  for (const r of sampleRows) {
    const age = ((r.lastFetchedAt?.getTime() ?? 0) - r.createdAt.getTime()) / 1000;
    console.log(
      `  ${r.owner}/${r.name} fetchStatus=${r.fetchStatus} created→fetched=${age.toFixed(1)}s`
    );
  }

  console.log(
    `\nTOTAL wall-clock: ${((Date.now() - T_OVERALL_START) / 1000).toFixed(1)}s`
  );
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
