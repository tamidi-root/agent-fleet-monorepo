import path from "path";
import url from "url";
import TsconfigPathsPlugin from "tsconfig-paths-webpack-plugin";
import CopyPlugin from "copy-webpack-plugin";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

//-- One ES module bundle per entry: `<outputDir>/index.js` + a package.json with "type": "module".
//-- ts-loader runs the TypeScript compiler, which emits the decorator metadata ClaireJS injection needs.
export default (tsEntry, outputDir) => ({
    entry: tsEntry,
    target: "node22",
    devtool: "source-map",
    experiments: {
        outputModule: true,
        topLevelAwait: true,
    },
    resolve: {
        extensions: [".ts", ".js"],
        plugins: [new TsconfigPathsPlugin({ configFile: path.resolve(__dirname, "./lambda-tsconfig.json") })],
    },
    module: {
        rules: [
            {
                test: /\.ts$/,
                loader: "ts-loader",
                exclude: /node_modules/,
                options: {
                    configFile: path.resolve(__dirname, "./lambda-tsconfig.json"),
                    transpileOnly: true,
                },
            },
            {
                test: /\.(js)$/,
                resolve: { fullySpecified: false },
            },
        ],
    },
    //-- optional peer deps of mongodb / clairejs that are not installed compile to a stub that throws when
    //-- required; the libraries load them inside try/catch
    ignoreWarnings: [/Critical dependency/, /Can't resolve/],
    plugins: [
        new CopyPlugin({
            patterns: [{ from: path.join(__dirname, "package.json"), to: path.resolve(__dirname, outputDir) }],
        }),
    ],
    output: {
        clean: true,
        filename: "index.js",
        path: path.resolve(__dirname, outputDir),
        module: true,
        library: { type: "module" },
    },
    optimization: {
        nodeEnv: false,
        minimize: false,
    },
});
