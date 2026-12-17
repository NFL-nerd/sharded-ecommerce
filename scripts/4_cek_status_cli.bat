@echo off
title Verifikasi Status Replikasi & Fragmentasi CLI
echo === 0. DUA PORT INSTANCE AKTIF (3306 & 3307) ===
netstat -ano | findstr ":3306 :3307" | findstr "LISTENING"
echo.
echo === 1. SHOW MASTER STATUS (NODE 1 - PORT 3306) ===
D:\xampp\mysql\bin\mysql.exe -h 127.0.0.1 -P 3306 -u root -e "SHOW MASTER STATUS;"
echo.
echo === 2. SHOW SLAVE STATUS (NODE 2 - PORT 3307) ===
D:\xampp\mysql\bin\mysql.exe -h 127.0.0.1 -P 3307 -u root -e "SHOW SLAVE STATUS\G" | findstr /R "Master_Port Slave_IO_Running Slave_SQL_Running Seconds_Behind_Master Master_Log_File Read_Master_Log_Pos Exec_Master_Log_Pos Last_Error"
echo.
echo === 3. TABEL & VIEW FRAGMENTASI DI NODE 2 (:3307) ===
D:\xampp\mysql\bin\mysql.exe -h 127.0.0.1 -P 3307 -u root db_akademik -e "SHOW TABLES; SELECT * FROM v_mahasiswa_horizontal; SELECT * FROM v_mahasiswa_vertikal;"
pause
