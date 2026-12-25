// eslint.config.js — flat config（ESLint 10）
// task-4：禁「??.length」形态。P100 事故：TopFavoriteTournaments 空表回 JSON null，
// favTopQuery.data?.items.length 的 ?. 只护了 data，items 为 null 时 null.length 炸穿后台。
// AST 形态：MemberExpression(optional=false, property=length/map/..., object=MemberExpression(optional=true))
import tsParser from '@typescript-eslint/parser';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
    {
        files: ['**/*.{ts,tsx,js,jsx,mjs,cjs}'],
        ignores: ['dist/**', 'node_modules/**', 'src-tauri/**'],
        plugins: { 'react-hooks': reactHooks },
        languageOptions: {
            parser: tsParser,
            ecmaVersion: 'latest',
            sourceType: 'module',
            parserOptions: { ecmaFeatures: { jsx: true } },
        },
        rules: {
            // 注册规则定义（源码里有 4 处 eslint-disable react-hooks/exhaustive-deps），默认 off 不新增压告警
            'react-hooks/exhaustive-deps': 'off',
            'no-restricted-syntax': [
                'warn',
                {
                    // [optional=false] 限定：?.x 后接**非可选** .length/.map/... 才报
                    // （q?.items.length 是 P100 炸弹形态；q?.items?.length 全链安全不报）
                    selector: 'MemberExpression[optional=false][property.name=/^(length|map|filter|slice|forEach|reduce|some|every|find|flatMap|sort)$/][object.type="MemberExpression"][object.optional=true]',
                    message: '可选链 ?.x 后直接接 .length 等——x 可能是 null（后端空表回 JSON null），改成 ?. 或 ?? []',
                },
            ],
        },
    },
];