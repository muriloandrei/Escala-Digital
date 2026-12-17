-- Executar como SAVEG (dono de SGN_USUARIO e de PK_ESCALA_INTELIGENTE).
-- 1. Grant para o login da Escala aceitar a senha trocada no dia: quando a senha digitada nao bate
--    com SGN_ESC_USUARIO, a aplicacao (ESCALAINT) le SGN_USUARIO.SENHA e DT_HR_ULT_SENHA do mesmo
--    USUARIO_ID/LOGIN e, se a senha mudou depois da ultima copia e o MD5 bate, grava o bcrypt na Escala.
--    Sem este grant o login segue como antes (so a carga diaria traz a senha nova).
--    Objeto lido configuravel em AUTH_ORIGEM_USUARIO_OBJETO (padrao SAVEG.SGN_USUARIO).
grant select on SGN_USUARIO to ESCALAINT;

-- 2. Diagnostico de um login que nao foi importado para SGN_ESC_USUARIO (somente leitura).
--    PKB_INTEGRA_USUARIOS ignora: login sem numero de loja no final, login ou USUARIO_ID duplicado,
--    senha nula ou fora do MD5 de 32 hex, loja nao cadastrada em SGN_ESC_LOJA, ou login ja usado
--    por outro USUARIO_ID na Escala. Nao mostra a senha.
select u.usuario_id, u.login,
       regexp_substr(upper(trim(u.login)), '([0-9]+)[^0-9]*$', 1, 1, null, 1) as loja_do_login,
       case when u.senha is null then 'NULA'
            when regexp_like(u.senha, '^[0-9A-Fa-f]{32}$') then 'MD5' else 'INVALIDA' end as senha,
       (select count(*) from SGN_USUARIO x where upper(trim(x.login)) = upper(trim(u.login))) as qtd_login,
       (select count(*) from SGN_USUARIO x where x.usuario_id = u.usuario_id) as qtd_id,
       (select count(*) from ESCALAINT.SGN_ESC_LOJA l
         where l.loja = to_number(regexp_substr(upper(trim(u.login)), '([0-9]+)[^0-9]*$', 1, 1, null, 1))) as loja_cadastrada,
       (select count(*) from ESCALAINT.SGN_ESC_USUARIO e
         where upper(trim(e.login)) = upper(trim(u.login)) and e.usuario_id <> u.usuario_id) as login_em_outro_id
  from SGN_USUARIO u
 where upper(trim(u.login)) = 'ALAN.CINTRA';
