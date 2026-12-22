import * as path from 'path'
import { fileURLToPath } from 'url'
import wp from 'webpack'
import { AngularWebpackPlugin } from '@ngtools/webpack'

const dirname = fileURLToPath(new URL('.', import.meta.url))

export default {
    target: 'node',
    entry: './src/index.ts',
    context: dirname,
    devtool: false,
    mode: 'production',
    output: {
        path: path.resolve(dirname, 'dist'),
        filename: 'index.js',
        pathinfo: true,
        libraryTarget: 'umd',
        publicPath: 'auto',
    },
    // Tabby's own plugins ship unminified too: stack traces stay readable
    optimization: { minimize: false },
    // Keep __dirname: bin/ is found relative to dist/
    node: { __dirname: false },
    resolve: { extensions: ['.ts', '.js'] },
    module: {
        rules: [{ test: /\.ts$/, loader: '@ngtools/webpack' }],
    },
    // Tabby provides these at runtime. A bundled copy would be a second Angular or a second set of services
    externals: [
        'native-process-working-directory',
        'ngx-toastr',
        /^@angular\//,
        /^@ng-bootstrap\//,
        /^rxjs/,
        /^tabby-/,
    ],
    plugins: [
        new wp.SourceMapDevToolPlugin({
            exclude: [/node_modules/],
            filename: '[file].map',
            moduleFilenameTemplate: 'webpack-tabby-agents:///[resource-path]',
        }),
        new AngularWebpackPlugin({
            tsconfig: path.resolve(dirname, 'tsconfig.json'),
            directTemplateLoading: false,
            jitMode: true,
        }),
    ],
}
