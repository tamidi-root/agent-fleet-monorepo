import path from "path";
import url from "url";
import TsconfigPathsPlugin from "tsconfig-paths-webpack-plugin";
import CopyPlugin from "copy-webpack-plugin";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

//-- One bundle per Lambda: `<name>-dist/index.js` (ES module) + a package.json with "type": "module".
export default (tsEntry, outputDir) => ({
    entry: tsEntry,
    target: "node22",
    experiments: {
        outputModule: true,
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
        ],
    },
    //-- the Lambda Node.js runtime ships the AWS SDK v3
    externals: [/^@aws-sdk\//],
    externalsType: "module",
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
